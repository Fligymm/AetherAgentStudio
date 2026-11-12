# ESLint 扫描范围

`npm run lint` 执行 `eslint .`，覆盖应用源码、配置、测试和 `scripts/`。以下目录不属于 Aether 应用的 lint 范围：

- `dist/`、`dist-electron/`、`node_modules/`：构建产物和依赖；
- `tools/dsh-status-badge/**`：未跟踪的 DSH 浏览器插件 bundle。其 `lib/client.js` 运行在 DSH Web 宿主提供的浏览器环境中，使用宿主注入的全局 `window`，并有意保留不读取异常对象的 `catch`；它不是 Aether 应用构建或运行时的一部分。

因此 `eslint.config.js` 只排除这个具体工具目录，不关闭应用代码的规则，也不删除或改写该未跟踪文件。若该插件未来纳入版本管理并成为正式代码，应把它移入独立的 lint 配置（补充浏览器 globals 并处理未使用异常变量），而不是继续忽略。

验证：

```powershell
npm run lint      # exit 0
npx eslint src tests  # exit 0
```

该范围修正不改变 TypeScript 类型检查、测试或构建结果。