# 移植 sm4-vue 适配器

**优先级**：P1 · 覆盖另一类平台
**编号**：#0005

上游 [`hanyuana/dicom-cloud-exporter`](https://github.com/hanyuana/dicom-cloud-exporter)（MIT，0★）已验证该类平台可用：
分享链接 + 页面内 SM4 加密 + 原始 DICOM。移植成 `src/vendors/sm4-vue/`。

**好消息（已实测）**：国密不需要任何第三方库。Node 22 的 `node:crypto` 已内置
`sm4-cbc`、`sm3`、`SM2` 曲线，`wrapped-key.js` 已支持传 `cipher: 'sm4-cbc'`。
`sm-crypto` 已 archived，`gm-crypt` 最后提交 2023 年，都不该引入。

- [ ] 移植取图逻辑，改为契约实现（不写盘、不重试、不排序）
- [ ] 加 L1 fixture（脱敏响应），断网可测
- [ ] 文件头写明改编来源仓库、作者、MIT 协议
- [ ] 输出质量标记 `original-dicom`
- [ ] 若该平台实际是页面内加解密，优先调用页面自身函数，不要在 Node 侧重写
