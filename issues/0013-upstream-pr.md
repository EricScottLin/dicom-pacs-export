# 向上游提交 PR：dcmjs 缺 JPEG→Secondary Capture

**优先级**：P2 · 社区贡献，非本项目阻塞
**编号**：#0013

审计发现一个明确的空缺：`dcmjs` 的 `packages/encapsulated/` 只有
`encapsulate.js` 和 `encapsulatedPdf.js`，**没有「JPEG → Secondary Capture DICOM」的封装**。
而这恰恰是"云影像平台只给渲染图"场景的刚需。

我们自己在 `src/dcm/build.js` 已经手写了这部分（实测 pydicom 可解），具备贡献条件。

## 策略

按审计结论，重点仓库**都没有 CONTRIBUTING.md**，所以：

1. **先开 issue 问意愿**，不要直接提大 PR
2. issue 里说清楚：场景（渲染 JPEG 无原始 DICOM）、现有实现位置、可提供的测试
3. 得到正面回应再提 PR，附最小可运行示例与合成测试数据（绝不含真实影像）

## 任务

- [ ] 在 dcmjs 开 issue，描述需求与我们的实现
- [ ] 准备合成测试数据（纯色 JPEG + 假元数据）
- [ ] 若上游接受，把封装逻辑整理成独立模块
- [ ] 同时考虑反向：把 `dicomweb-client` 的 multipart 解析模式用在 #0006

## 备注

类似地，`hanyuana/dicom-cloud-exporter` 与我们同题但缺 Part 10 封装与适配器抽象。
可以在它的 issue 区提出「封装成 DICOM」的需求，而不是直接改它的架构。
