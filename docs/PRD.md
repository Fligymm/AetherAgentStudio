# 产品需求基线

状态：设计基线，尚未实现。来源：`docs/开发任务书.md`，本文件只固化 Phase 0 文档基线需要的范围。

## 产品定位

Aether Agent Studio 是 Windows 优先的可配置、可运行、可审计 AI Agent 工作台。用户可以管理 Agent 定义、模型连接、受限工具、运行记录和版本。

## 第一版范围

- Agent 创建、编辑、复制、归档和版本管理。
- OpenAI-compatible 云端 API 与 Ollama 本地模型适配。
- SQLite 本地数据与迁移。
- 有限轮数 Agent Runtime、工具注册、参数校验、权限审批和审计。
- Windows 安装、升级、卸载和数据保留验证。

## 明确不在当前阶段

Phase 0 不初始化 Electron、React、TypeScript、Vite 工程，不安装 npm 依赖，不编写可运行应用，不执行构建或测试，也不实现 Runtime、真实模型请求、工具执行、数据库迁移、UI 页面或安装包。第一版也不允许任意 Shell、任意目录访问、无人审批的高风险操作、第三方插件自动执行或云端账号体系。

Phase 1 才建立最小可启动、可检查、可构建的 Electron + React + TypeScript + Vite 应用骨架；具体任务以架构、安全和测试文档为准。

## 验收原则

所有功能必须有明确输入、输出、错误路径和测试；安全策略优先于便利性；未验证的能力不得在界面或文档中宣称可用。
