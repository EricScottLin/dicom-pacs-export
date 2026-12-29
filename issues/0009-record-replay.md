# 录制回放与 fixture 分级

**优先级**：P1 · 无样例开发的前提
**编号**：#0009

`docs/30-contribution-guide.md` §4 定义了 L0/L1/L2 三级 fixture。
需要工具支持：录制、裁剪、脱敏、回放。

- [ ] `record`：边浏览边把请求/响应存为 fixture
- [ ] 脱敏：影像替换为合成图，字段值替换但保留结构
- [ ] `test --adapter X --fixture L2` 在断网环境通过
- [ ] CI 不需要任何真实链接
