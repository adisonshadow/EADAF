# 写入校验（高级，默认关闭）

> 适用版本：当前开发版（2026-11-22 新增）
> 开关位置：管理台 → 系统运维 → 系统设置 → **API 服务** → 写入校验（高级）

## 为什么默认关闭

EADAF 的网关写入（Data API 的 `create` / `updateOne`）默认只做「参数结构 + 未建模字段」校验，不校验库内枚举、长度等约束。历史数据/老客户端可能不合规，直接开启会影响现有业务。

因此这是一个**可选的高级能力**：默认 `off`，关闭时行为与之前完全一致。

## 三个模式

| 模式 | 行为 |
| --- | --- |
| `off`（默认） | 不校验，保持旧行为 |
| `warn` | 校验并写告警日志，但**放行**写入（适合先观察存量数据） |
| `reject` | 校验不通过返回 **400**，带 `validationErrors`，不落库 |

## 作用范围

只作用于**网关实体写**：

- 已发布 Data API 的 `create` / `updateOne`，且服务未使用自定义写 SQL；
- TypeScript Handler、自定义 SQL 服务**不受影响**；
- 读操作不受影响。

## 校验内容

- **必填**（仅 `create`）：字段 `typeormConfig.nullable === false`、无默认值/主键/自增；
- **类型**：整数、数字、布尔、日期、JSON、字符串；
- **长度**：`varchar/char` 的 `length`；
- **枚举**：字段 `columnInfo.enumConfig.enumCode` 对应的枚举值。

`updateOne` 只校验实际提交的字段，不要求补全必填字段。

## 错误响应示例

```json
{
  "code": 400,
  "message": "写入校验未通过：status: 不在枚举 IPS:production:WorkCardStatus 内（允许：...）",
  "data": {
    "validationErrors": [
      { "field": "status", "message": "不在枚举 ... 内（允许：...）" }
    ]
  }
}
```

## 开启方式

1. 管理台 → 系统运维 → 系统设置 → API 服务；
2. 找到「写入校验（高级）」；
3. 先选「仅告警」，观察日志与业务影响；
4. 确认无存量脏数据后，再选「拒绝非法写入」。

也可以通过 API 设置：

```http
PUT /api/v1/system/features
{ "writeValidationMode": "warn" }
```

读取：`GET /api/v1/system/features` 的 `writeValidationMode`。

## 实现位置

- 校验器：`backend/src/services/apiService/writeValidationService.js`
- 接入点：`backend/src/services/apiService/apiServiceExecutionService.js` 的 `executeCreate` / `executeUpdateOne`
- 开关：`backend/src/services/system/systemService.js`（`system_features.writeValidationMode`，默认 `off`）
- 单测：`backend/src/services/apiService/writeValidationService.test.js`
