# dicom-pacs-export

从各种医院影像来源（网页分享链接、DICOMweb 服务器、传统 DIMSE PACS）把影像归到本地的通用框架。

CLI 命令名仍是 `pacs-export`（包名是 `dicom-pacs-export`）。目标不是"支持某一家医院的 PACS"，而是**让新增一家厂商只写一个适配器**。

医院是采购方不是研发方：同一厂商在 N 家医院部署的是同一套软件，接口、DOM、加密基本一致，只有域名和租户不同。所以适配器绑定**厂商/产品**，`N 家医院 ≈ 1 个适配器 + N 行配置`。参见 [docs/40-vendor-landscape.md](docs/40-vendor-landscape.md)。

## 为什么需要它

同一种需求，各家医院的技术栈完全不一样：

| 场景 | 取数方式 | 拿到的东西 |
|---|---|---|
| 云影像分享链接（eFilm） | 驱动网页查看器翻页，截获 XHR | 渲染好的 JPEG + 另一接口的层信息 |
| 云影像分享链接（另一厂商） | 页面内直接 fetch 接口 | 原始 DICOM |
| 医院开放的 DICOMweb | QIDO-RS + WADO-RS | 原始 DICOM |
| 传统 PACS（开端口） | C-FIND / C-GET | 原始 DICOM |

没有现成工具能同时覆盖，原因是**采集模型不同**：有的能"要第 N 张"，有的只给你一个查看器、必须真的翻页。现有开源项目基本只做其中一种，代码里直写该平台的接口。

本项目的核心主张：把这些差异关进适配器，让编排层统一。

## 三种来源，一个流水线

```
                    ┌─────────────────────────────────────────┐
  来源类型           │  core 编排层（平台无关）                  │
                    │                                         │
  share-link ──┐    │  probe → open → discover → plan         │
  dicomweb  ──┼──▶ │        → acquire → decode → assemble    │
  dimse     ──┘    │        → verify → report                │
                    └─────────────────┬───────────────────────┘
                                      │ 只依赖契约
                    ┌─────────────────┴───────────────────────┐
                    │  厂商适配器层（每个厂商/产品一个）          │
                    │  registry/hosts.json 提供 host→vendor 加速  │
                    │  efilm-2.0 / sm4-vue / dicomweb-generic  │
                    │  / dimse-generic / ...                   │
                    └─────────────────────────────────────────┘
```

`core` 负责浏览器与 CDP、会话等待、断点续传、去重排序、写盘、JPEG→DICOM 封装、校验、脱敏报告。适配器只回答"这家医院怎么取"。

## 设计原则

1. **UI 驱动是一等公民**。不能假设每家都有可直调的取图接口；必须允许"操作页面 → 截获响应"这一采集方式。
2. **输出统一到 DICOM**。源只给 JPEG 时，用层信息封装成 Part 10 DICOM，下游阅片软件行为一致。
3. **一切可回放**。适配器靠脱敏 fixture 开发和回归，不依赖随时可用的真实链接。
4. **贡献门槛要低到不泄露隐私**。平台指纹报告只含结构不含数据。
5. **不绕过任何认证**。凭证与密钥一律来自页面运行时，不内置、不猜测、不爆破。

## 非目标

- 不是 DICOM 浏览器/阅片器，不做诊断
- 不做匿名化脱敏后分发，只做"你自己的影像归到本地"
- 不绕过医院认证、不遍历他人影像、不做高频批量抓取
- 不内置任何医院专属密钥或 cookie

## 用法

```bash
# 看这个平台该用哪个适配器
pacs-export resolve "<分享链接>"

# 下载（JPEG 会自动封装成 Part 10 DICOM）
pacs-export download "<分享链接>" --out ./out

# 只下某些序列；保留患者信息写入 DICOM（默认不写）
pacs-export download "<分享链接>" --out ./out --series 2,3 --keep-phi

# 校验环境与适配器
pacs-export doctor

# 生成脱敏平台指纹（想为某个平台贡献适配器时用这个，不要贴真实链接）
pacs-export fingerprint "<分享链接>" --out fingerprint.json

# DICOMweb 服务器（不需要浏览器）
pacs-export download "https://server/dicom-web" --out ./out --token "$PACS_EXPORT_TOKEN"
```

中断直接重跑即可：已写入的文件会跳过（`.progress.json` 记录）。

## 规划中的仓库结构

```
pacs-export/
├── bin/
│   └── pacs-export.js          # CLI 入口：discover/download/verify/doctor/fingerprint/record/test
├── src/
│   ├── core/
│   │   ├── pipeline.js         # 阶段编排
│   │   ├── session.js          # 会话等待、失效探测
│   │   ├── capture.js          # 注入页面的 XHR/fetch 拦截器（ui-driven 用）
│   │   ├── ui.js               # 通用页面操作：click/scrollUntil/waitFor
│   │   ├── plan.js             # 由 study 生成任务
│   │   ├── assemble.js         # 排序、去重、命名
│   │   ├── resume.js           # .progress.json 断点续传
│   │   ├── verify.js           # 完整性校验
│   │   ├── fingerprint.js      # doctor --report 的脱敏指纹生成 + PHI lint
│   │   ├── recorder.js         # record/replay fixture
│   │   └── errors.js           # AdapterError 与错误码
│   ├── dcm/
│   │   ├── build.js            # JPEG/PNG + CanonicalMeta → Part 10 DICOM
│   │   ├── tags.js             # 标签映射表
│   │   └── verify.js           # DICM 魔数、必填标签校验
│   └── vendors/
│       ├── _template/          # 新厂商适配器模板（含最小 fixture）
│       ├── efilm-2.0/
│       ├── sm4-vue/
│       ├── dicomweb-generic/
│       └── dimse-generic/
├── registry/                   # 公共登记表（可选加速层，不是事实来源）
│   ├── vendors.json            # 厂商目录：id / 能力摘要 / 输出质量 / 状态
│   └── hosts.json              # host → vendor 映射（含证据与置信度）
├── deployments/                # 本地部署配置（私有，优先级最高）
│   ├── example-hospital.json
│   └── （真实部署配置属于私有层，已 gitignore）
├── fixtures/
│   └── <adapter-id>/{fingerprint.json, responses/, synthetic/, expected/}
├── docs/
│   ├── 10-adapter-interface.md
│   ├── 20-capability-matrix.md
│   └── 30-contribution-guide.md
└── package.json                # Node >= 22，零运行时依赖
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/10-adapter-interface.md](docs/10-adapter-interface.md) | 适配器契约：能力声明、方法、Session/Frame 结构、参考实现 |
| [docs/20-capability-matrix.md](docs/20-capability-matrix.md) | 能力矩阵：维度定义、已知平台实测状态、合法组合、难支持情形 |
| [docs/30-contribution-guide.md](docs/30-contribution-guide.md) | 贡献指南：新增适配器的步骤、脱敏指纹规范、fixture 分级、PR 检查表 |
| [docs/40-vendor-landscape.md](docs/40-vendor-landscape.md) | 厂商格局：公开资料能查到什么、招投标数据源、技术指纹识别 |
| [THIRD_PARTY.md](THIRD_PARTY.md) | 第三方参考与许可证清单、依赖规则、如何引入新依赖 |
| [PRIVACY.md](PRIVACY.md) | 隐私与脱敏规则（硬约束）：什么绝对不能出现、平台匿名描述规范 |
| [docs/80-dicom-compat.md](docs/80-dicom-compat.md) | DICOM 兼容性验证：dcmtk/pydicom 实测、发现的问题与校验清单 |
| [docs/70-efilm-notes.md](docs/70-efilm-notes.md) | eFilm 实测笔记：明文截获、两个 filePath 前缀坑、为什么放弃 UI 驱动 |
| [docs/research/README.md](docs/research/README.md) | **研究任务分工图**：9 个可并行的外部调研任务及其解锁关系 |
| [docs/50-hospital-registry.md](docs/50-hospital-registry.md) | 医院登记表：host 索引、Schema、解析优先级、置信度与过期、冲突处理、维护方式 |

## 隐私（先读这条）

公开部分只描述**平台类型**，不描述**任何一次具体部署**。

- 不出现患者信息、影像、UID、检查日期
- 不出现**医院名称与域名**
- 不出现精确张数、序列数等能定位到个案的数字
- 平台只以产品名指代，例如「eFilm 平台」「某 wrapped-key 平台」

`registry/hosts.json` 默认是空的：host → 厂商映射属于使用者本地私有信息，项目不预置任何医院条目。
真实部署配置在 `deployments/` 且已 gitignore。

完整规则与"已犯过的错误"留档见 [PRIVACY.md](PRIVACY.md)。
提交前跑 `npm run lint:privacy`。

## 合规边界

只能用于导出**你本人、或你持有书面授权的患者**的影像。导出的数据含个人健康信息，应仅保存于受控设备，不得上传公开位置。本项目不是医疗器械，不提供任何诊断意见。
