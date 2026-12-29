# 医院与厂商登记表

适配器绑厂商，医院通过一个映射表指向厂商。这份文档定义映射表怎么存、怎么用、怎么活。

## 1. 三层结构

```
src/vendors/<vendor-id>/          ① 厂商适配器：代码，一个厂商一份
registry/hosts.json               ② 主机登记表：host → vendor，公共、可贡献
deployments/<hospital>.json       ③ 医院部署配置：本地、私有、可选
```

| 层 | 谁维护 | 是否必需 | 失效后果 |
|---|---|---|---|
| ① 适配器 | 开发者 | **必需** | 该厂商完全不可用 |
| ② 登记表 | 社区 | 可选 | 退回运行时探测，仅慢一点 |
| ③ 部署配置 | 使用者本人 | 可选 | 同上 |

**核心原则：登记表只是加速器，不是事实来源。** 真相永远是运行时探测。登记表错了、过期了、被人乱写了，最坏结果只是"多花几秒探测"，绝不会导出错误数据。

## 2. 为什么按 host 索引，而不是按医院名

工具拿到的是一个 URL，不是医院名。用户也不知道"这家医院用的哪家厂商"——这正是他们来提 issue 的原因。

所以登记表的主键是**主机名**：

```
pacs.example.cn  → efilm-2.0
```

医院名只作为可读标签。这样解析是 O(1)，且用户不需要知道任何背景知识。

**多租户修正**：区域影像平台常见一个域名服务多家医院，用子域或参数区分：

```
h001.region-pacs.example.cn   → 某区域平台，tenant=h001
region-pacs.example.cn?...tenantId=xxx
```

因此条目允许可选的 `tenant`：

- `null`：该 host 只有一套系统
- `"subdomain"`：租户在子域第一段
- `"query:tenantId"`：租户在查询参数里

`tenant` 只影响"同一 host 下是否可能对应不同厂商"，不影响解析逻辑。同一 host 的多家医院共用同一个 vendor 时，只写一条。

## 3. 文件格式

### 3.1 `registry/hosts.json`

按主机聚合，一个 host 一条（host 可以是通配）：

```json
{
  "version": 1,
  "entries": [
    {
      "host": "pacs.example.cn",
      "vendor": "efilm-2.0",
      "label": null,
      "tenant": null,
      "confidence": "confirmed",
      "evidence": {
        "type": "field-test",
        "ref": "实测导出 806 张影像，见 fixtures/efilm-2.0",
        "reportedAt": "2026-12-29"
      },
      "verifiedAt": "2026-12-29",
      "notes": "分享链接经 /efilmApi/share/QR 跳转到 /adicomview/toOtherPage"
    },
    {
      "host": "*.region-pacs.example.cn",
      "vendor": "sm4-vue",
      "label": "某区域影像平台",
      "tenant": "subdomain",
      "confidence": "likely",
      "evidence": { "type": "fingerprint", "ref": "issue #12", "reportedAt": "2026-01-01" },
      "verifiedAt": null,
      "notes": ""
    }
  ]
}
```

字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `host` | 是 | 完整主机名或 `*.` 通配；大小写不敏感 |
| `vendor` | 是 | 必须对应 `src/vendors/<id>` 真实存在，CI 校验 |
| `label` | 否 | 医院/平台可读名，仅展示用 |
| `tenant` | 否 | `null` / `subdomain` / `query:<key>` |
| `confidence` | 是 | `confirmed` / `likely` / `stale` |
| `evidence.type` | 是 | `field-test` / `fingerprint` / `procurement` / `vendor-doc` |
| `evidence.ref` | 是 | 可追溯的引用：issue 号、fixture 路径、招标公告链接 |
| `verifiedAt` | 否 | 最后一次实测日期。`null` 表示从未实测 |
| `notes` | 否 | 一句话说明怎么判定的 |

### 3.2 `registry/vendors.json`

厂商目录，给人和给 CI 用：

```json
{
  "version": 1,
  "vendors": [
    {
      "id": "efilm-2.0",
      "name": "eFilm 网页查看器 2.0",
      "product": "云影像分享查看器",
      "adapter": "src/vendors/efilm-2.0",
      "capabilitiesSummary": "share-link / ui / ui-driven / wrapped-key / jpeg / lazy",
      "status": "experimental",
      "outputQuality": "rendered-jpeg"
    }
  ]
}
```

`status`：`experimental` / `beta` / `stable` / `deprecated`。
`outputQuality`：`original-dicom` / `rendered-jpeg` / `mixed` —— 让用户一眼知道拿到的是什么质量。

### 3.3 `deployments/<hospital>.json`（本地、私有）

```json
{
  "vendor": "efilm-2.0",
  "label": null,
  "baseUrl": "https://pacs.example.cn",
  "share": {
    "pathPattern": "/efilmApi/share/QR",
    "queryKeys": ["no", "e", "rtCode", "rtType", "v", "shareInfo"]
  },
  "overrides": {}
}
```

本地配置优先级最高，用户可随时覆盖公共登记表的判断。

## 4. 解析流程

```
resolve(url)
  │
  ├─ 1. 抽取 host + pathPattern
  ├─ 2. 查本地 deployments  → 命中则直接用（最高优先级）
  ├─ 3. 查 registry/hosts.json → 命中则作候选
  ├─ 4. 有候选：加载对应 vendor 适配器
  │      └─ 运行时校验：实际端点/DOM 与适配器预期一致吗？
  │           ├─ 一致 → 用
  │           └─ 不一致 → 记 drift，退回步骤 5
  └─ 5. 无候选或有 drift：遍历所有 vendor 的 probe，取最高分
         ├─ score ≥ 0.5 → 用
         └─ 都不够 → 打印已注册厂商清单 + 提示"可能需要新增适配器"
```

**drift 处理**：登记表说 efilm-2.0，但页面已经不是那个结构，说明厂商升级了或换了系统。此时：

1. 不阻塞用户，退回运行时 probe
2. 生成一条 drift 报告（脱敏），提示用户"登记表可能过期，要不要提交更新"
3. 不自动改写登记表

## 5. 置信度与过期

| confidence | 含义 | 工具行为 |
|---|---|---|
| `confirmed` | 有实测证据（field-test） | 直接用，跳过 probe |
| `likely` | 只有指纹或招标证据 | 直接用，但跳过 probe 前先做一次轻量校验 |
| `stale` | 超过 18 个月未验证，或收到冲突报告 | 只作提示，强制走 probe |

**必须承认的现实：这份表会衰减。** 医院换系统的周期大概 5–8 年，厂商升级版本可能改接口，`verifiedAt` 就是保质期。工具在 `doctor` 里明确打印"该条目已 20 个月未验证"，而不是假装它是新鲜的。

自动衰减规则（CI 定时跑，不需要联网）：

- `verifiedAt` 距今 > 18 个月 → `likely` 降 `stale`
- `confidence: confirmed` 但 `verifiedAt: null` → 数据不一致，CI 报错

## 6. 冲突处理

同一 host 被报告了两个不同 vendor：

1. 两条都保留，都标 `confidence: likely`，加 `conflictWith` 字段互指
2. 解析时遇到冲突 → 不走捷径，直接 probe
3. 在 issue 里跟踪，等一条 `field-test` 证据出现后裁决

**不做的事**：不按"报告数量"投票。三个没实测的人说 A、一个实测的人说 B，正确答案是 B。证据等级 > 数量。

## 7. 怎么维护（三条来源）

| 来源 | 证据等级 | 获取方式 |
|---|---|---|
| 用户实测 | `field-test` / confirmed | 导出成功后可选上报 |
| 指纹报告 | `fingerprint` / likely | issue 模板提交 |
| 招投标公告 | `procurement` / likely | 各省级公共资源交易平台、中国政府采购网 |

**注意 `procurement` 的局限**：中标供应商是"谁卖的系统"，不一定等于"网页查看器是谁的"。CMO/PACS/RIS 可能来自不同厂商，而分享链接只跟影像查看器那部分有关。所以招标证据只能算 `likely`，必须实测才能升 `confirmed`。

## 8. 自动登记（opt-in，绝不上传）

导出成功后：

```
导出完成：8 个序列 / 806 张影像
检测到该平台：pacs.example.cn → efilm-2.0（已登记，confirmed）
本次实测通过，是否更新 verifiedAt？(y/N)
```

如果是未登记的 host：

```
该主机未登记。要不要生成一条登记建议？
（只包含主机名、厂商、路径模式；不含影像、患者信息、分享链接）
→ 已写入 ./registry-suggestion.json，可自行决定是否提交
```

**工具永远不联网上报。** 这是硬规则：默认本地积累，用户自己决定要不要贴到 issue。

## 9. 隐私边界

登记表可以公开，因为：

- 主机名是公网可访问的地址
- "某医院用某厂商的系统"属于招标公开信息
- **不包含**任何患者数据、影像、分享链接、访问令牌

但要求：

- 条目里**绝对不写**分享链接（含 `no=` / `shareInfo=` 这类访问凭证）
- 医院名可选。不想写就留空，只留 host。功能不受影响
- 支持完全离线：`--no-registry` 只用本地 deployments 或纯探测

## 10. 局限（写在前面）

1. **它会过期**。这是公开信息本身的属性，不是实现缺陷。
2. **它不可能完整**。中国有几千家医院，登记表只能覆盖被报告过的。
3. **它不是必需**。没有登记表，工具靠 probe 一样能用，只是首次慢一点。
4. **它不能替代实测**。`likely` 条目必须经用户实测才能升 `confirmed`。

所以设计上把它放在"可选加速层"，而不是架构核心。这也是为什么本文档第 1 节第一句就写"登记表只是加速器，不是事实来源"。
