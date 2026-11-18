# Aether Agent Studio 智能体工作台软件 V0.1.0

## 用户操作手册

**著作权人：** 【待填】  
**编制日期：** 2026-11-18

> 截图占位请替换为真实界面截图；截图中不得出现 API Key、密码、个人文件内容或其他敏感数据。

## 1. 软件简介

Aether Agent Studio 是一款本地运行的 AI 智能体工作台。用户可以在本机配置模型、创建 Agent、运行对话，并通过受控工具访问工作区。软件采用 Electron + React + TypeScript 架构，业务数据保存在本机 SQLite 数据库。

主要能力：

- 模型配置与本地保存；
- Agent 创建、编辑、删除；
- 对话运行与运行记录；
- 工具目录与权限授权；
- 逐调用审批；
- 权限审计；
- 工作区元数据读取；
- Stage 2 创建型文件/目录写入。

## 2. 安装与启动

### 2.1 系统要求

- Windows 10/11 x64；
- 8 GB 以上内存；
- 可用磁盘空间 500 MB 以上。

### 2.2 安装

1. 运行安装程序：
   ```text
   Aether Agent Studio Setup 0.1.0.exe
   ```
2. 选择安装目录；
3. 完成安装；
4. 从开始菜单或安装目录启动。

![安装界面](screenshots/install.png)

### 2.3 首次启动

首次启动会初始化本地数据库。应用数据位于：

```text
%APPDATA%\aether-agent-studio
```

![主界面](screenshots/main.png)

## 3. 模型配置

1. 打开 **Models**；
2. 新建模型配置；
3. 填写模型标识、服务地址和凭据引用；
4. 保存并测试。

API Key 不写入源码、日志或普通数据库字段。

![模型配置](screenshots/models.png)

## 4. 创建 Agent

1. 打开 **Agents**；
2. 点击新建；
3. 填写名称；
4. 选择已保存模型；
5. 选择可用工具；
6. 保存。

![Agent 创建](screenshots/agent-create.png)

Agent 的工具范围只决定“可请求”，实际执行还受权限和审批约束。

## 5. 运行对话

1. 打开 Agent；
2. 输入消息；
3. 点击发送；
4. 查看运行状态和输出；
5. 可取消正在运行的请求。

![对话运行](screenshots/run.png)

运行记录保存在本机，包含状态、事件和错误码。

## 6. 工具权限

### 6.1 权限模型

- 默认拒绝；
- 权限必须显式授予；
- 权限可撤销；
- 高风险工具必须审批；
- 审批绑定具体调用，不可跨调用重放。

### 6.2 授权

1. 打开 **Security → Tool permissions**；
2. 选择 Agent；
3. 勾选：
   - `workspace:read`
   - `workspace:write`（Stage 2）
4. 保存。

![权限授权](screenshots/permissions.png)

### 6.3 撤销

取消勾选并保存。撤销后新的调用立即被拒绝。

## 7. Stage 与工具

### 7.1 Stage 0

默认关闭，不注册工作区工具。

### 7.2 Stage 1

注册：

```text
workspace.list
workspace.stat
```

仅返回工作区元数据，不读取文件内容。

### 7.3 Stage 2

注册：

```text
workspace.write-file
workspace.mkdir
```

仅允许在固定工作区根内创建，不允许覆盖、删除、移动。

切换 Stage 后必须重启应用。

![Stage 设置](screenshots/stage.png)

## 8. 审批

### 8.1 发起

Stage 2 写工具调用会进入：

```text
awaiting_approval
```

### 8.2 审批卡片

审批卡片显示：

- 工具名；
- 操作类型；
- 相对路径；
- 写入字节数；
- createOnly。

![审批卡片](screenshots/approval.png)

### 8.3 拒绝

点击 **Deny**：

- 不产生文件或目录；
- 审批不可再次使用。

### 8.4 批准

点击 **Approve**：

- 审批被消费；
- 执行结果写入运行记录；
- 同一审批不能重放。

## 9. 工作区

默认工作区：

```text
%APPDATA%\aether-agent-studio\agent-workspace
```

Stage 2 支持：

```text
workspace.mkdir
workspace.write-file
```

限制：

- 只新建；
- 不支持覆盖；
- 不支持删除；
- 不支持移动；
- 禁止绝对路径、`..`、UNC；
- 禁止符号链接/目录联接；
- 单文件最大 64 KiB。

## 10. 运行记录与审计

运行详情包含：

- 状态；
- 事件序列；
- 工具调用；
- 审批；
- 错误码。

权限页显示最近的授予/撤销事件。

![审计](screenshots/audit.png)

## 11. 常见问题

### 11.1 工具调用返回 MISSING_PERMISSION

检查 Agent 是否获得对应权限：

```text
workspace:read
workspace:write
```

### 11.2 Stage 2 不可选

确认使用的是包含 Stage 2 的构建，并完全退出旧进程后重启。

### 11.3 审批后仍未创建

检查：

- 审批是否已批准；
- Run 是否成功；
- 目标路径是否已存在；
- 是否有 `WORKSPACE_ALREADY_EXISTS`。

### 11.4 数据库无法打开

确认没有其他实例占用数据库；备份后重启。

## 12. 数据与卸载

卸载程序默认保留用户数据。如需彻底删除，请手动备份后删除：

```text
%APPDATA%\aether-agent-studio
```

## 13. 版本信息

- 软件名称：Aether Agent Studio 智能体工作台软件
- 版本：V0.1.0
- 开发完成日期：2026-11-18
- 著作权人：【待填】

## 14. 截图清单

提交前替换以下占位：

- `screenshots/install.png`
- `screenshots/main.png`
- `screenshots/models.png`
- `screenshots/agent-create.png`
- `screenshots/run.png`
- `screenshots/permissions.png`
- `screenshots/stage.png`
- `screenshots/approval.png`
- `screenshots/audit.png`