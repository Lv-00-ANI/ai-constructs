# 本地服务使用说明

知识库以本地 HTTP 服务形式常驻运行，浏览器直接访问即可。

---

## 访问地址

```
http://127.0.0.1:7788/
```

| 路径 | 内容 |
|---|---|
| `/` | 站点首页（分类导航） |
| `/search.html` | 离线检索页 |
| `/proj/vllm.html` | 项目介绍页 |
| `/design/paged-kv-cache.html` | 设计页 |
| `/api/health` | 服务状态与接口清单 |
| `/api/stats` | 统计 |
| `/api/search?q=&topK=` | 四路融合检索（JSON） |

---

## 日常操作

### 打开（最常用）

双击桌面 **「知识库」** 快捷方式。

- 服务已在运行 → 直接打开浏览器
- 服务未运行 → 自动在后台启动，等 5 秒后打开

### 手动控制

在 `知识库/` 目录下：

```powershell
.\start-kb.ps1    # 启动（会先 build）
.\stop-kb.ps1     # 停止
.\open-kb.ps1     # 打开浏览器，必要时先启动
```

### 开机自启

已放入启动文件夹：

```
%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\KnowledgeBase.lnk
```

登录 Windows 后自动在后台启动，不弹窗口。

**要取消自启**：删掉上面那个 `.lnk` 文件即可。

---

## 服务形态

| 项 | 值 |
|---|---|
| 监听地址 | `127.0.0.1:7788`（**仅本机**，局域网不可访问） |
| 进程 | `node src/cli/main.mjs serve --port 7788` |
| 启动时动作 | 先 `build`（校验 + 建索引 + 生成站点），再起服务 |
| 数据来源 | `content/**/*.md`（唯一事实源） |
| 派生物 | `index/`、`site/`，可随时删除重建 |

## 内容更新后

改了 `content/` 下的 Markdown 后，有两种方式生效：

| 方式 | 操作 |
|---|---|
| **重建** | `node src/cli/main.mjs build`，然后刷新浏览器 |
| **热更新** | 调 `POST /api/reindex`，不重启服务 |

> 页面内容变了但索引没变时，检索结果会滞后，但页面本身仍是最新（静态站点每次 build 重生成）。

---

## 故障排查

| 现象 | 检查 |
|---|---|
| 浏览器打不开 | `Get-NetTCPConnection -LocalPort 7788 -State Listen` 看是否在听 |
| 端口被占用 | `stop-kb.ps1` 停止旧进程，或改用 `--port` 换端口 |
| 页面 404 | 先 `build`，`site/` 目录可能不存在 |
| 中文乱码 | 页面本身是 UTF-8，检查浏览器编码设置 |

## 为什么只监听 127.0.0.1

服务带 `POST /api/doc` 写入接口——校验通过即落盘。
**不暴露到局域网**，避免同网段其他设备未经授权改动知识库。

若确需局域网访问，修改 `src/cli/server.mjs` 的 `server.listen(port, '127.0.0.1')`，
并自行承担鉴权缺失的风险。
