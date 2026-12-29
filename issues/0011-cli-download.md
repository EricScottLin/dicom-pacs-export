# CLI download 命令

**优先级**：P1
**编号**：#0011

目前 CLI 只有 `resolve` / `doctor`。

- [ ] `download <url> --out <dir> [--series N] [--concurrency 1]`
- [ ] `--keep-phi`：是否把患者信息写进封装后的 DICOM（默认不写）
- [ ] `--no-registry`：完全离线，只用本地 deployments
- [ ] 退出码：0 成功 / 1 部分失败 / 2 参数错误 / 3 会话失效
