import { join, resolve } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from "electron";
import { createDesktopServices } from "./bootstrap.js";
import {
  registerConnectionHandlers,
  registerDiagnosticsHandler,
  registerPersistenceHandlers,
  registerProjectPreviewHandlers,
  registerRenderHandlers,
  registerScratchpadHandlers,
  registerSpeechServiceHandlers,
  registerScriptGenerationHandlers,
  registerSpeechCacheHandlers,
} from "./ipc.js";
import { isApprovedExternalUrl, SECURE_WEB_PREFERENCES } from "./security.js";
import { createRenderMediaProtocolHandler } from "./renderMediaProtocol.js";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "studynarrator-media",
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
]);

let runtime: Awaited<ReturnType<typeof createDesktopServices>> | undefined;

async function createWindow() {
  const window = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 720,
    minHeight: 600,
    backgroundColor: "#eaf0f2",
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: join(__dirname, "preload.cjs"),
    },
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isApprovedExternalUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, targetUrl) => {
    if (targetUrl !== window.webContents.getURL()) event.preventDefault();
  });

  const rendererUrl =
    process.env.STUDYNARRATOR_RENDERER_URL ?? "http://127.0.0.1:5173";
  if (app.isPackaged) {
    await window.loadFile(resolve(__dirname, "../../web/dist/index.html"));
  } else {
    await window.loadURL(rendererUrl);
  }

  if (process.env.STUDYNARRATOR_OPEN_DEVTOOLS === "true") {
    window.webContents.openDevTools({ mode: "detach" });
  }
}

void app.whenReady().then(async () => {
  runtime = await createDesktopServices({
    defaultDataDirectory: app.getPath("userData"),
  });
  registerDiagnosticsHandler(ipcMain, runtime.service, runtime.context);
  registerPersistenceHandlers(ipcMain, runtime.persistence);
  if (runtime.connection && runtime.voiceCatalog)
    registerConnectionHandlers(
      ipcMain,
      runtime.connection,
      runtime.voiceCatalog,
    );
  if (runtime.speechServices)
    registerSpeechServiceHandlers(ipcMain, runtime.speechServices);
  if (runtime.scratchpad)
    registerScratchpadHandlers(ipcMain, runtime.scratchpad);
  if (runtime.projectPreview)
    registerProjectPreviewHandlers(ipcMain, runtime.projectPreview);
  if (runtime.renders) registerRenderHandlers(ipcMain, runtime.renders, dialog);
  if (runtime.scriptGeneration)
    registerScriptGenerationHandlers(ipcMain, runtime.scriptGeneration, dialog);
  if (runtime.renders)
    protocol.handle(
      "studynarrator-media",
      createRenderMediaProtocolHandler(runtime.renders),
    );
  registerSpeechCacheHandlers(ipcMain, runtime.speechCache);
  await createWindow();
});

app.on("window-all-closed", () => app.quit());
let shutdownComplete = false;
app.on("before-quit", (event) => {
  if (shutdownComplete || !runtime) return;
  event.preventDefault();
  void runtime.dispose().finally(() => {
    shutdownComplete = true;
    app.quit();
  });
});
