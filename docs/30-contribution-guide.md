# 贡献指南

这个项目的价值取决于覆盖多少家医院的平台，而作者不可能拥有所有平台的账号。所以贡献体系的设计目标是：**让别人帮你，代价足够低、风险足够小。**

## 1. 三种贡献，按门槛从低到高

| 方式 | 需要写代码 | 需要提供数据 | 耗时 |
|---|---|---|---|
| A. 提交平台指纹 | 否 | 否（自动脱敏） | 2 分钟 |
| B. 报告某适配器在某家医院不工作 | 否 | 否（附指纹 + 报错） | 5 分钟 |
| C. 新增或修正适配器 | 是 | 是（脱敏 fixture） | 半天起 |

绝大多数人只需要做 A。这正是本设计要解决的"找不到样例"问题——**指纹不是样例数据，但它足够让你判断该写什么适配器**。

## 2. 平台指纹（方式 A）

### 2.1 生成

```bash
pacs-export fingerprint "<分享链接>" --out fingerprint.json
# 或：pacs-export doctor --report "<分享链接>"
```

它做三件事：打开链接、观察页面发出的请求、**把观察结果脱敏**成纯结构描述。

> 已实现（`src/core/fingerprint.js`）。输出前会用 `src/core/privacy.js` 自检，
> 命中任何原始值（域名、分享令牌、实例 UID、患者信息）就**拒绝输出**，而不是提醒你手改。

### 2.2 格式

```json
{
  "fingerprintVersion": 1,
  "generatedAt": "2026-12-29T03:20:00Z",
  "generator": "pacs-export/0.1.0",
  "url": {
    "scheme": "https",
    "hostHint": "pacs.***.cn",
    "pathPattern": "/efilmApi/share/QR",
    "queryKeys": ["no", "e", "rtCode", "rtType", "v", "shareInfo"]
  },
  "transport": {
    "kind": "xhr",
    "requestCount": 421,
    "contentTypes": ["application/json;charset=UTF-8", "image/jpeg;charset=UTF-8"]
  },
  "endpoints": [
    {
      "path": "/adicomview/study/getJpeg",
      "method": "POST",
      "count": 210,
      "contentType": "image/jpeg;charset=UTF-8",
      "requestShape": {
        "sign": "string:hex64",
        "signType": "string:enum",
        "aesKey": "string:base64",
        "nonceStr": "string:32",
        "timestamp": "number:ms",
        "encryptType": "string:enum",
        "encryptData": "string:hex"
      },
      "responseShape": { "raw": "binary" }
    },
    {
      "path": "/adicomview/study/getInfo",
      "method": "POST",
      "count": 206,
      "contentType": "application/json;charset=UTF-8",
      "responseShape": {
        "status": "string",
        "message": "string",
        "encrypt": {
          "sign": "string:hex64",
          "aesKey": "string:base64",
          "timestamp": "string:number",
          "encryptData": "string:hex"
        }
      }
    }
  ],
  "page": {
    "title": "影像浏览",
    "framework": { "vue": false, "react": false, "jquery": true },
    "globals": ["CryptoJS", "JSEncrypt", "publicRSA", "privateAES", "generateEncryptData", "decryptAjaxResult"],
    "domAnchors": [".order-info-part[data-seriesuid]", ".thumb-series-number", ".panelCanvas-study"],
    "hasCanvasOnly": false
  },
  "storage": {
    "cookieNames": ["sl-session"],
    "localStorageKeys": [],
    "sessionStorageKeys": []
  },
  "crypto": {
    "scheme": "wrapped-key",
    "signature": "HmacSHA256",
    "cipher": "AES-CBC-Pkcs7",
    "ivSource": "constant-in-js"
  },
  "verdict": {
    "suggestedCapabilities": {
      "auth": "share-link",
      "discover": "ui",
      "acquire": "ui-driven",
      "crypto": "wrapped-key",
      "payload": "jpeg",
      "metaSource": "separate-response",
      "paging": "lazy",
      "needsHuman": false
    },
    "expired": false,
    "notes": ["响应为密文，需页面内解密", "取图请求与元数据请求成对出现"]
  }
}
```

### 2.3 脱敏规则（工具强制执行，人工复核）

| 内容 | 处理 |
|---|---|
| URL 查询参数**值** | 全部删除，只保留 key 名 |
| 主机名 | 保留 TLD，中间打 `***` |
| 所有响应 JSON 的**值** | 替换成 `type:length`，如 `string:hex64`、`number:ms` |
| UID（`1.2.840.…`） | 替换为 `<uid>`，只记格式与出现次数 |
| 姓名 / 患者 ID / 出生日期 / 病历号 | 替换为 `<phi>`，**绝不出现在任何字段名以外的位置** |
| 页面 `innerText` | 不保留，只输出布尔判断（是否命中失效提示词） |
| 影像像素 | 绝不包含；`responseShape` 对二进制只写 `binary` |
| Cookie / Storage | 只留 key 名，值一律不输出 |
| 分享链接 | **绝不包含**。链接里的 `no=` / `shareInfo=` 是访问凭证 |

工具内置 `--check` 会扫一遍产物，命中以下模式直接拒绝输出：

- 连续 13–19 位数字（身份证/病历号/手机号）
- `1.2.840.` 等 UID 前缀
- 2000–2100 之间的 `YYYY-MM-DD` 日期串
- 形如 `X=长串base64` 的参数值
- 中文字符连续 ≥2 且上下文含 `姓名|患者|病人`

### 2.4 提交方式

贴到 issue（新建 "平台指纹" 模板），一行摘要 + JSON 附件。**不要贴真实分享链接**。

## 3. 新增适配器（方式 C）

### 3.1 步骤

```bash
pacs-export doctor --report          # 1. 先拿指纹，判断是否已有适配器可用
cp -r src/adapters/_template src/adapters/<vendor-id>   # 2. 从模板开始
```

3. **填 `capabilities`**：照 §2 指纹里的 `suggestedCapabilities` 抄，然后人工核对。
4. **实现 `probe`**：写 URL/页面特征判断。宁可保守（`score` 偏低），不要抢别人的活。
5. **实现 `open`**：等到"确实可以取数"的信号（列表元素出现、页面全局变量就绪），不要用固定 `sleep`。
6. **实现 `discover`**：先只打印，不下载。确认序列数、描述、`seriesUid` 都对。
7. **实现 `acquire`**：先只取单序列的前 3 帧。`api` 类直接调；`ui-driven` 类用 `capture.reset()` → 触发 → `capture.wait()`。
8. **实现 `decode`**：解密/解码。密钥从运行时取，不硬编码。
9. **补 fixture 与测试**（见 §4）。
10. **跑通后提交**，附脱敏后的 `discover` 输出与导出报告。

### 3.2 硬性要求

- `decode` 里**不得出现任何密钥字面量**（公钥、对称密钥、IV 都不行）。一律从页面运行时或请求/响应体里取。
- 不得写 `setTimeout` 式的等待循环。用 `capture.wait`、`ui.waitFor`、`ui.scrollUntil`。
- 不得在适配器里写盘、排序、去重、重试——这些是 core 的职责，重复实现会导致行为不一致。
- 不得为了"能跑"而关闭校验（`--no-verify`、忽略 DICM 魔数等）。
- 不得提交真实影像、真实患者信息、真实分享链接。

### 3.3 命名

- 目录 id 用 `<厂商或产品>-<大版本>`：`efilm-2.0`、`dcm4chee-5`
- 通用实现用 `-generic` 后缀：`dicomweb-generic`
- 同一产品不同版本接口不同则分目录，不要写 `if (version === 2)` 分支

## 4. fixture 分级

没有真实链接也能开发的唯一办法。三级，按能公开的程度递进：

| 级别 | 内容 | 能否入公开仓库 | 用途 |
|---|---|---|---|
| **L0 指纹** | §2 的结构描述 | ✅ 可以 | 判断适配器类型 |
| **L1 响应样本** | 响应 JSON 保留结构、值替换为假值；影像替换为纯色 1×1 JPEG | ✅ 可以（需复核） | 测 `decode` 逻辑 |
| **L2 合成影像** | 程序生成的伪 DICOM（pydicom 造）或纯色 JPEG + 完整假元数据 | ✅ 必须提交 | 测 `assemble`/`verify`/封装 |

目录结构：

```
fixtures/<adapter-id>/
  fingerprint.json          # L0
  responses/
    discover.json           # L1：discover 阶段的响应
    acquire-001.json        # L1：一帧的请求+响应结构
  synthetic/
    series-001/             # L2：可直接跑完整流水线
      IM0001.dcm …
  expected/
    result.json             # 期望输出（文件数、排序、元数据）
```

测试跑在 L1/L2 上，CI 不联网。`pacs-export test --adapter efilm-2.0 --fixture L2` 应能在无网络环境通过。

## 5. PR 检查表

提 PR 前逐条自查：

- [ ] `pacs-export doctor` 对该平台输出正常
- [ ] `capabilities` 与实测行为一致（尤其 `acquire` 与 `paging`）
- [ ] `probe` 的 `score` 不会误抢其他适配器（跑一遍全部 fixture 的 probe）
- [ ] 无任何密钥/公钥/IV 字面量（`grep -rE 'BEGIN PUBLIC KEY|privateAES|iv\s*=\s*["'\'']' src/adapters/`）
- [ ] 无 `setTimeout` 轮询
- [ ] 有 L1 或 L2 fixture，且 `test` 在断网下通过
- [ ] 导出报告含 `quality` 字段（是原始 DICOM 还是渲染 JPEG）
- [ ] `npm run license-check` 通过；若移植了外部代码，文件头写明来源与许可证
- [ ] 文档更新：`docs/20-capability-matrix.md` 主表加一行
- [ ] 不含真实影像/患者信息/分享链接
- [ ] 提交信息说明"哪家平台、什么组合、实测到什么程度"

## 6. 隐私红线

完整规则见 [PRIVACY.md](../PRIVACY.md)。**这一节优先于任何功能需求。**


违反任何一条直接关闭 PR，不讨论：

0. 提交任何**具体医院**的名称、域名、内网地址——平台只能写产品名或方案族

1. 提交真实患者影像、姓名、ID、检查号、UID
2. 提交可用的分享链接或访问令牌
3. 在代码或 fixture 里留下能访问真实医院系统的凭据
4. 提交的测试数据能从真实数据反推

不确定时，用 L0 指纹就够了——它能表达 90% 的适配器设计信息。

## 7. 契约版本演进

`adapter.contract` 对应框架契约版本：

- 新增**可选**能力或字段 → 不变更 `contract`
- 修改现有方法的语义/签名 → `contract` 主版本 +1，core 保留上一个版本的兼容层
- 删除能力 → 提前一个 minor 版本标记 `deprecated`

旧适配器不升级时，core 打印警告但继续工作；跨两个主版本后移除。

## 8. 不要做的事

- **不要为了覆盖更多医院而放宽"不绕过认证"**。过不去的平台标 `UNSUPPORTED`，这是特性不是缺陷。
- **不要收集用户数据**。工具不联网上报，指纹由用户自己决定要不要贴。
- **不要把"能导出"当成"该导出"**。README 里的授权边界是项目的一部分。
