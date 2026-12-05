import {
  startFakeSpeachesServer,
  type FakeSpeachesDialect,
  type FakeSpeachesScenario,
} from "./index.js";

const port = Number.parseInt(
  process.env.STUDYNARRATOR_FAKE_SPEACHES_PORT ?? "18080",
  10,
);
const host = process.env.STUDYNARRATOR_FAKE_SPEACHES_HOST ?? "127.0.0.1";
const scenario = (process.env.STUDYNARRATOR_FAKE_SPEACHES_SCENARIO ??
  "healthy") as FakeSpeachesScenario;
const dialect: FakeSpeachesDialect =
  process.env.STUDYNARRATOR_FAKE_SPEACHES_DIALECT === "mlxAudio"
    ? "mlxAudio"
    : "speaches";
const server = await startFakeSpeachesServer({
  host,
  port,
  scenario,
  dialect,
});

process.stdout.write(
  `Fake Speaches listening at ${server.baseUrl} (${dialect}, ${scenario})\n`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.close().finally(() => process.exit(0));
  });
}
