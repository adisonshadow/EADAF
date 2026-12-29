'use strict';

/**
 * 应用 ↔ 组织范围（`department_applications`）双向服务。
 *
 * 组织侧（DepartmentController）仍直接读写同一张 `department_applications`；
 * 应用侧通过本服务查看 / 绑定 / 解绑 / 新建并绑定，两边语义保持一致：
 * - 绑定一个组织后，该组织（含所有未删除下级组织）的成员才可通过 SSO 进入应用；
 * - 应用令牌不受组织范围影响；
 * - 停用 / 过期 / 已删除的组织仍保留展示，并给出不可用原因；
 * - 运行时仍由 `applicationOrgAccessService.evaluateUserApplicationAccess` 实时判定，本服务不做缓存。
 */

const { Op } = require('sequelize');
const { validate: isUuid } = require('uuid');
const { sequelize, Department, DepartmentApplication } = require('../models');
const { withExpiryState, isDepartmentUsableForInheritance } = require('./departmentExpiry');
const { expandDepartmentSubtree } = require('./applicationOrgAccessService');

const MAX_BIND_DEPARTMENTS = 200;
const ALLOWED_DEPARTMENT_STATUS = new Set(['ACTIVE', 'DISABLED']);

function httpError(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

function toPlain(value) {
  return value && typeof value.toJSON === 'function' ? value.toJSON() : (value || {});
}

function normalizeIdList(value, fieldName = 'department_ids') {
  if (!Array.isArray(value)) throw httpError(`${fieldName} 必须为数组`, 400);
  const ids = [];
  const seen = new Set();
  for (const raw of value) {
    const id = String(raw ?? '').trim();
    if (!id) continue;
    if (!isUuid(id)) throw httpError(`${fieldName} 包含非法 UUID：${id}`, 400);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function normalizeDepartmentStatus(value) {
  if (value === undefined || value === null || value === '') return 'ACTIVE';
  const status = String(value).trim().toUpperCase();
  if (!ALLOWED_DEPARTMENT_STATUS.has(status)) {
    throw httpError('组织状态只能为 ACTIVE 或 DISABLED', 400);
  }
  return status;
}

/** 组织不可用原因：deleted / expired / disabled / null */
function resolveAvailability(dept, now = new Date()) {
  if (!dept || dept.deleted_at) {
    return { usable: false, effectiveStatus: 'DELETED', unavailableReason: 'deleted' };
  }
  const state = withExpiryState(dept, now);
  if (state.expired) return { usable: false, effectiveStatus: 'EXPIRED', unavailableReason: 'expired' };
  const status = String(state.status || 'ACTIVE').toUpperCase();
  if (status !== 'ACTIVE') {
    return { usable: false, effectiveStatus: status, unavailableReason: 'disabled' };
  }
  return { usable: true, effectiveStatus: 'ACTIVE', unavailableReason: null };
}

/**
 * 计算每个绑定组织子树内的「生效组织数」（含自身，仅统计未删除且当前可用的组织）。
 * 与运行时 `expandDepartmentSubtree` 口径一致：
 * - 已删除的绑定根 → 0（其下级不会经该根获得访问）；
 * - 停用 / 过期的根 → 自身不计入，但仍可统计可用下级；
 * - 仅统计未删除组织。
 */
function computeSubtreeCounts(departments, now = new Date()) {
  const byId = new Map();
  const children = new Map();
  for (const raw of departments) {
    const dept = toPlain(raw);
    if (!dept.department_id) continue;
    const id = String(dept.department_id);
    byId.set(id, dept);
    if (dept.deleted_at) continue;
    const parentId = dept.parent_id ? String(dept.parent_id) : null;
    if (!parentId) continue;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(id);
  }
  const usableCache = new Map();
  const isUsable = (dept) => {
    const id = String(dept.department_id);
    if (!usableCache.has(id)) usableCache.set(id, isDepartmentUsableForInheritance(dept, now));
    return usableCache.get(id);
  };
  const cache = new Map();
  const walk = (rootId, { rootDeleted = false } = {}) => {
    if (rootDeleted) return { effectiveCount: 0, descendantCount: 0 };
    const visited = new Set();
    let total = 0;
    let usable = 0;
    const stack = [rootId];
    while (stack.length) {
      const current = stack.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      const dept = byId.get(current);
      if (!dept || dept.deleted_at) continue;
      total += 1;
      if (isUsable(dept)) usable += 1;
      const kids = children.get(current) || [];
      for (const kid of kids) stack.push(kid);
    }
    return { effectiveCount: usable, descendantCount: total };
  };
  for (const [id, dept] of byId.entries()) {
    if (!cache.has(id)) cache.set(id, walk(id, { rootDeleted: Boolean(dept.deleted_at) }));
  }
  return cache;
}

function formatOrganizationItem(department, binding, { parentName, counts, now = new Date() } = {}) {
  const dept = toPlain(department);
  const availability = resolveAvailability(dept, now);
  const state = withExpiryState(dept, now);
  const departmentId = String(dept.department_id);
  const count = counts?.get(departmentId) || { effectiveCount: 0, descendantCount: 0 };
  return {
    department_id: departmentId,
    name: dept.name || '(已删除组织)',
    description: dept.description ?? null,
    parent_id: dept.parent_id ? String(dept.parent_id) : null,
    parent_name: parentName ?? null,
    status: availability.effectiveStatus === 'DELETED'
      ? 'DELETED'
      : String(state.status || 'ACTIVE').toUpperCase(),
    is_temporary: Boolean(state.is_temporary),
    expires_at: state.expires_at || null,
    include_descendants: true,
    effective_status: availability.effectiveStatus,
    unavailable_reason: availability.unavailableReason,
    usable: availability.usable,
    effectiveCount: count.effectiveCount,
    descendantCount: count.descendantCount,
    bound_at: binding?.created_at || null,
  };
}

/** 读取应用直接绑定的组织列表（保留停用 / 过期 / 已删除组织） */
async function listApplicationOrganizations(application) {
  const applicationId = String(application?.application_id || '');
  const bindings = await DepartmentApplication.findAll({
    where: { application_id: applicationId },
    order: [['created_at', 'ASC']],
    raw: true,
  });
  const base = {
    application: {
      applicationId,
      code: application?.code || null,
      name: application?.name || null,
    },
    isSystemApplication: String(application?.code || '') === 'EADAF',
  };
  if (!bindings.length) return { ...base, items: [], total: 0 };

  const allDepartments = await Department.findAll({
    paranoid: false,
    attributes: [
      'department_id', 'name', 'parent_id', 'status', 'description',
      'department_type', 'is_temporary', 'expires_at', 'deleted_at', 'created_at',
    ],
  });
  const deptMap = new Map(allDepartments.map((row) => {
    const data = toPlain(row);
    return [String(data.department_id), data];
  }));
  const now = new Date();
  const counts = computeSubtreeCounts(allDepartments, now);

  const items = bindings.map((binding) => {
    const dept = deptMap.get(String(binding.department_id));
    const parentId = dept?.parent_id ? String(dept.parent_id) : null;
    const parentName = parentId ? (deptMap.get(parentId)?.name || null) : null;
    if (!dept) {
      return formatOrganizationItem(
        { department_id: binding.department_id, name: '(已删除组织)', status: 'DELETED', deleted_at: new Date(0) },
        binding,
        { parentName: null, counts, now },
      );
    }
    return formatOrganizationItem(dept, binding, { parentName, counts, now });
  });

  return { ...base, items, total: items.length };
}

/**
 * 校验绑定目标组织存在且未删除；返回部门行与提示。
 */
async function loadBindableDepartments(departmentIds, { transaction } = {}) {
  if (!departmentIds.length) return { departments: [], warnings: [] };
  const rows = await Department.findAll({
    where: { department_id: { [Op.in]: departmentIds } },
    paranoid: false,
    attributes: ['department_id', 'name', 'parent_id', 'status', 'is_temporary', 'expires_at', 'deleted_at'],
    transaction,
  });
  const map = new Map(rows.map((row) => [String(row.department_id), row]));
  const missing = departmentIds.filter((id) => !map.has(id));
  if (missing.length) {
    throw httpError(`部分组织不存在：${missing.join('、')}`, 400);
  }
  const deleted = departmentIds.filter((id) => map.get(id).deleted_at);
  if (deleted.length) {
    throw httpError(`组织已删除，无法绑定：${deleted.join('、')}`, 400);
  }
  const warnings = [];
  const now = new Date();
  for (const id of departmentIds) {
    const availability = resolveAvailability(toPlain(map.get(id)), now);
    if (!availability.usable) {
      warnings.push(`组织「${map.get(id).name || id}」当前${availability.unavailableReason === 'expired' ? '已过期' : '已停用'}，绑定后不会带来 SSO 访问效果`);
    }
  }
  return { departments: departmentIds.map((id) => map.get(id)), warnings };
}

/** 绑定已有组织（幂等：已绑定的跳过） */
async function bindApplicationDepartments(application, departmentIdsInput, { transaction } = {}) {
  const applicationId = String(application?.application_id || '');
  const departmentIds = normalizeIdList(departmentIdsInput, 'department_ids');
  if (!departmentIds.length) throw httpError('department_ids 不能为空', 400);
  if (departmentIds.length > MAX_BIND_DEPARTMENTS) {
    throw httpError(`单次最多绑定 ${MAX_BIND_DEPARTMENTS} 个组织`, 400);
  }

  const existingRows = await DepartmentApplication.findAll({
    where: { application_id: applicationId },
    attributes: ['department_id'],
    raw: true,
    transaction,
  });
  const boundSet = new Set(existingRows.map((row) => String(row.department_id)));
  const added = departmentIds.filter((id) => !boundSet.has(id));
  const alreadyBound = departmentIds.filter((id) => boundSet.has(id));

  const { departments, warnings } = await loadBindableDepartments(departmentIds, { transaction });

  if (added.length) {
    const rows = added.map((departmentId) => ({
      department_id: departmentId,
      application_id: applicationId,
    }));
    await DepartmentApplication.bulkCreate(rows, { ignoreDuplicates: true, transaction });
  }

  return {
    added,
    alreadyBound,
    departments: departments.map((dept) => {
      const data = toPlain(dept);
      return { department_id: String(data.department_id), name: data.name };
    }),
    warnings,
  };
}

/** 解除直接绑定；不存在的绑定 404 */
async function unbindApplicationDepartment(application, departmentIdInput, { transaction } = {}) {
  const applicationId = String(application?.application_id || '');
  const departmentId = String(departmentIdInput || '').trim();
  if (!isUuid(departmentId)) throw httpError('组织 ID 格式无效', 400);
  const binding = await DepartmentApplication.findOne({
    where: { application_id: applicationId, department_id: departmentId },
    transaction,
  });
  if (!binding) throw httpError('该组织未绑定到此应用', 404);
  const department = await Department.findByPk(departmentId, {
    paranoid: false,
    attributes: ['department_id', 'name', 'parent_id', 'status'],
    transaction,
  });
  await binding.destroy({ transaction });
  return {
    removed: true,
    department: department
      ? { department_id: String(department.department_id), name: department.name }
      : { department_id: departmentId, name: null },
  };
}

function normalizeCreateDepartmentInput(body = {}) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw httpError('组织名称不能为空', 400);
  if (name.length > 100) throw httpError('组织名称不能超过 100 个字符', 400);

  let parentId = body.parent_id;
  if (parentId === undefined || parentId === null || parentId === '') {
    parentId = null;
  } else {
    parentId = String(parentId).trim();
    if (!isUuid(parentId)) throw httpError('parent_id 格式无效，须为标准 UUID', 400);
  }

  let description = body.description;
  if (description !== undefined && description !== null && typeof description !== 'string') {
    throw httpError('description 必须为字符串', 400);
  }
  if (typeof description === 'string') description = description.trim();

  return {
    name,
    parent_id: parentId,
    description: description === undefined ? null : (description || null),
    status: normalizeDepartmentStatus(body.status),
  };
}

/**
 * 新建组织并绑定到当前应用（事务）：复用 `departments` 表与 `setApplications`。
 * @returns {Promise<{department:object, applications:Array}>}
 */
async function createDepartmentForApplication(application, body = {}, { transaction } = {}) {
  const applicationId = String(application?.application_id || '');
  const input = normalizeCreateDepartmentInput(body);

  if (input.parent_id) {
    const parent = await Department.findByPk(input.parent_id, {
      paranoid: false,
      attributes: ['department_id', 'name', 'deleted_at'],
      transaction,
    });
    if (!parent) throw httpError('上级组织不存在', 400);
    if (parent.deleted_at) throw httpError('上级组织已删除，无法在其下新建组织', 400);
  }

  const run = async (tx) => {
    const created = await Department.create({
      name: input.name,
      parent_id: input.parent_id,
      description: input.description,
      status: input.status,
    }, { transaction: tx });
    await created.setApplications([application], { transaction: tx });
    return created;
  };

  const created = transaction
    ? await run(transaction)
    : await sequelize.transaction(async (tx) => run(tx));

  const state = withExpiryState(created);
  return {
    department: {
      ...state,
      name: created.name,
      description: created.description ?? null,
      parent_id: created.parent_id ? String(created.parent_id) : null,
      status: String(created.status || 'ACTIVE').toUpperCase(),
      unavailable_reason: null,
      usable: true,
      include_descendants: true,
      effectiveCount: 1,
    },
    applications: [{
      application_id: applicationId,
      name: application?.name || null,
      code: application?.code || null,
    }],
  };
}

/**
 * 把若干 management_scope.orgIds（每个元素：null=全部；数组=选定组织）收敛为允许的组织 ID 集合。
 * 多个来源取交集；任何来源未设置 orgIds（null / undefined）不限制。
 * @param {Array<{orgIds?: string[]|null}>} scopes
 * @returns {Promise<{all:boolean, allowedIds:Set<string>}>}
 */
async function resolveAllowedOrganizationIds(scopes = []) {
  const restrictions = [];
  for (const scope of scopes) {
    if (!scope) continue;
    if (scope.unrestricted === true) continue;
    if (scope.orgIds === null || scope.orgIds === undefined) continue;
    if (!Array.isArray(scope.orgIds)) {
      // 无法识别的范围：按空范围处理（fail-closed）
      restrictions.push([]);
      continue;
    }
    restrictions.push(scope.orgIds.map(String));
  }
  if (!restrictions.length) return { all: true, allowedIds: null };

  let allowed = null;
  for (const restriction of restrictions) {
    const expanded = restriction.length
      ? await expandDepartmentSubtree(restriction)
      : [];
    const set = new Set(expanded.map(String));
    if (allowed === null) allowed = set;
    else allowed = new Set([...allowed].filter((id) => set.has(id)));
  }
  return { all: false, allowedIds: allowed || new Set() };
}

function assertOrganizationAllowed(allowed, departmentIds, { action = '操作' } = {}) {
  if (!allowed || allowed.all) return;
  const denied = (departmentIds || []).map(String).filter((id) => !allowed.allowedIds.has(id));
  if (denied.length) {
    throw httpError(`组织超出操作者的组织管理范围，无法${action}：${denied.slice(0, 5).join('、')}${denied.length > 5 ? ' 等' : ''}`, 403);
  }
}

module.exports = {
  MAX_BIND_DEPARTMENTS,
  normalizeIdList,
  normalizeDepartmentStatus,
  resolveAvailability,
  computeSubtreeCounts,
  formatOrganizationItem,
  listApplicationOrganizations,
  bindApplicationDepartments,
  unbindApplicationDepartment,
  normalizeCreateDepartmentInput,
  createDepartmentForApplication,
  resolveAllowedOrganizationIds,
  assertOrganizationAllowed,
};
