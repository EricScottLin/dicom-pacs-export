# 实现 core 流水线编排

**优先级**：P0 · 阻塞后续所有下载
**编号**：#0001

把 discover → plan → acquire → decode → assemble → verify → report 串起来。
目前只有契约校验（`src/core/contract.js`）和 CLI 的 resolve/doctor，流水线本身未实现。

- `src/core/pipeline.js`：按适配器声明的 capabilities 决定注入什么（capture/ui/dcm）
- `src/core/plan.js`：Study → Task[]，允许 imageCount 未知
- `src/core/assemble.js`：按 imagePositionPatient 投影排序、按 (seriesUid, contentHash) 去重、命名
- 错误处理走 `AdapterError.code`：可重试的指数退避，fatal 立即终止

- [ ] 用一个假适配器（返回合成帧）跑通全流程
- [ ] 重试/终止行为有测试覆盖
- [ ] 产出目录结构与 `docs/10-adapter-interface.md` §7 一致
