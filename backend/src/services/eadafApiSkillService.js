const fs = require('fs').promises;
const path = require('path');
const { findApplicationByKey } = require('./applicationApiCatalogService');

const SKILL_FILE_PATH = path.join(__dirname, '../../../docs/eadaf-api-skill/SKILL.md');

async function assertApplicationApiEnabled(applicationKey) {
  const application = await findApplicationByKey(applicationKey);
  if (!application) {
    throw Object.assign(new Error('应用不存在'), { status: 404 });
  }
  if (!application.api_enabled) {
    throw Object.assign(new Error('该应用未启用 API'), { status: 400 });
  }
  return application;
}

async function readSkillMarkdown() {
  try {
    return await fs.readFile(SKILL_FILE_PATH, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // 镜像里漏了 docs/eadaf-api-skill 时给一个能看懂的报错，不要把容器内路径暴露到匿名接口
    console.error(
      `[eadaf-api-skill] 文档缺失：${SKILL_FILE_PATH}。打包时须由 scripts/deploy/build/Dockerfile.api 拷入 /app/docs。`
    );
    throw Object.assign(new Error('API Skill 文档未随本服务发布，请联系平台管理员检查部署包'), {
      status: 503,
    });
  }
}

function parseSkillVersion(markdown) {
  const match = String(markdown || '').match(/^---[\s\S]*?\nversion:\s*['"]?([^'"\n]+)['"]?/m);
  return match ? match[1].trim() : null;
}

/**
 * 返回 EADAF API 调用 Skill（Markdown 原文，供 AI / 工具直接读取）。
 */
async function getPublicApiSkillMarkdown(applicationKey) {
  await assertApplicationApiEnabled(applicationKey);
  const markdown = await readSkillMarkdown();
  return {
    markdown,
    version: parseSkillVersion(markdown),
    contentType: 'text/markdown; charset=utf-8',
  };
}

module.exports = {
  getPublicApiSkillMarkdown,
  parseSkillVersion,
};
