'use strict';

/**
 * 组织的「有效类型」：只要自身或任一祖先组织是 OBSERVER，就算观察者。
 *
 * 为什么要向上找祖先：观察者组织通常只标在根上（例如「总经理办公室」），
 * 其下级部门（综合组、秘书组等）默认仍是 BUSINESS；这些下级的人员同样
 * 属于观察者范围，PCS 侧必须按只读处理。
 */
const { QueryTypes } = require('sequelize');
const sequelize = require('../config/database');
const SCHEMA = require('../models/schemaName');

const OBSERVER = 'OBSERVER';
const BUSINESS = 'BUSINESS';
const MAX_DEPTH = 50;

async function getEffectiveDepartmentType(departmentId) {
  if (!departmentId) return BUSINESS;

  const rows = await sequelize.query(
    `WITH RECURSIVE ancestors AS (
       SELECT department_id, parent_id, department_type
       FROM "${SCHEMA}"."departments"
       WHERE department_id = :departmentId AND deleted_at IS NULL
       UNION ALL
       SELECT d.department_id, d.parent_id, d.department_type
       FROM "${SCHEMA}"."departments" d
       INNER JOIN ancestors a ON d.department_id = a.parent_id
       WHERE d.deleted_at IS NULL
     )
     SELECT bool_or(UPPER(COALESCE(department_type, 'BUSINESS')) = 'OBSERVER') AS is_observer
     FROM ancestors`,
    {
      replacements: { departmentId },
      type: QueryTypes.SELECT,
    },
  );

  return rows[0]?.is_observer ? OBSERVER : BUSINESS;
}

module.exports = {
  getEffectiveDepartmentType,
  OBSERVER,
  BUSINESS,
  MAX_DEPTH,
};
