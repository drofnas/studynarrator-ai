import type { APIRequestContext, Page } from "@playwright/test";
import {
  FAKE_MLX_AUDIO_MODEL_ID,
  startFakeSpeachesServer,
  type FakeSpeachesServer,
} from "@studynarrator/fake-speaches";
import {
  configureConnection,
  expect,
  openRoute,
  test,
  type StudyNarratorTestApplication,
} from "../support/studyNarratorTest.js";

interface ListedService {
  serviceId: string;
  shortName: string;
  backendId: string;
  baseUrl: string | null;
  defaultModelId: string | null;
  defaultVoiceId: string | null;
}

async function listServices(
  request: APIRequestContext,
  application: StudyNarratorTestApplication,
): Promise<ListedService[]> {
  const response = await request.get(
    `${application.baseUrl}/api/speech-services`,
  );
  expect(response.ok()).toBe(true);
  return (await response.json()) as ListedService[];
}

function serviceNames(page: Page) {
  return page
    .getByRole("list", { name: "Speech services" })
    .getByRole("listitem")
    .locator("strong");
}

/** Runs a test body against a second fake server speaking MLX Audio. */
async function withMlxAudio(
  body: (mlx: FakeSpeachesServer) => Promise<void>,
): Promise<void> {
  const mlx = await startFakeSpeachesServer({ dialect: "mlxAudio" });
  try {
    await body(mlx);
  } finally {
    await mlx.close();
  }
}

async function addMlxThroughApi(
  request: APIRequestContext,
  application: StudyNarratorTestApplication,
  mlx: FakeSpeachesServer,
): Promise<ListedService> {
  const response = await request.post(
    `${application.baseUrl}/api/speech-services`,
    {
      data: {
        kind: "mlxAudio",
        shortName: "mlx",
        baseUrl: mlx.baseUrl,
        defaultModelId: FAKE_MLX_AUDIO_MODEL_ID,
        defaultVoiceId: "serena",
        timeoutSeconds: 2,
        retryCount: 0,
      },
    },
  );
  expect(response.status()).toBe(201);
  return (await response.json()) as ListedService;
}

test.describe("Multiple speech services", () => {
  test.beforeEach(async ({ page, studyNarrator }) => {
    await configureConnection(page, studyNarrator);
  });

  test("adds an MLX Audio service from its catalog, tests it, and persists it", async ({
    page,
    request,
    studyNarrator,
  }) => {
    await withMlxAudio(async (mlx) => {
      await openRoute(page, studyNarrator, "/settings/general");
      await expect(serviceNames(page)).toHaveText(["speaches"]);
      await expect(
        page.getByRole("button", { name: "Remove speaches" }),
      ).toBeDisabled();

      await page.getByRole("button", { name: "Add speech service" }).click();
      await expect(
        page.getByRole("heading", { name: "Add a speech service" }),
      ).toBeVisible();
      await expect(page.getByLabel("Kind")).toHaveValue("mlxAudio");
      await expect(page.getByLabel("Short name")).toHaveValue("mlx");
      await page.getByLabel("Address").fill(mlx.baseUrl);
      // The fake server listens on loopback, which a Docker server cannot
      // reach on the host, so the form suggests host.docker.internal.
      await expect(page.getByLabel("Address")).toHaveAccessibleDescription(
        new RegExp(
          `points to its own container.*http://host\\.docker\\.internal:${new URL(mlx.baseUrl).port}`,
          "u",
        ),
      );
      await page.getByRole("button", { name: "Refresh catalog" }).click();
      await expect(page.getByLabel("Model")).toHaveValue(
        FAKE_MLX_AUDIO_MODEL_ID,
      );
      await page.getByLabel("Default Voice").selectOption("vivian");
      await page.getByRole("button", { name: "Add and Test" }).click();

      await expect(
        page.getByText("Added mlx. Connection test: connected."),
      ).toBeVisible();
      await expect(serviceNames(page)).toHaveText(["speaches", "mlx"]);
      await expect(
        page.getByRole("button", { name: "Remove speaches" }),
      ).toBeEnabled();
      expect(
        mlx.getState().requests.some(({ path }) => path === "/v1/models"),
      ).toBe(true);

      const services = await listServices(request, studyNarrator);
      expect(services.map(({ shortName }) => shortName)).toEqual([
        "speaches",
        "mlx",
      ]);
      expect(services[1]).toMatchObject({
        backendId: "mlxAudio",
        baseUrl: mlx.baseUrl,
        defaultModelId: FAKE_MLX_AUDIO_MODEL_ID,
        defaultVoiceId: "vivian",
      });

      await page.reload();
      await expect(serviceNames(page)).toHaveText(["speaches", "mlx"]);
    });
  });

  test("reorders services and keeps the order after a reload", async ({
    page,
    request,
    studyNarrator,
  }) => {
    await withMlxAudio(async (mlx) => {
      const added = await addMlxThroughApi(request, studyNarrator, mlx);
      await openRoute(page, studyNarrator, "/settings/general");
      // The service was added behind the open page's back; load it again.
      await page.reload();
      await expect(serviceNames(page)).toHaveText(["speaches", "mlx"]);
      await expect(
        page.getByRole("button", { name: "Move mlx down" }),
      ).toBeDisabled();

      await page.getByRole("button", { name: "Move mlx up" }).click();
      await expect(
        page.getByText("Moved mlx up. It is now number 1 in order."),
      ).toBeVisible();
      await expect(serviceNames(page)).toHaveText(["mlx", "speaches"]);
      await expect(
        page.getByRole("button", { name: "Move mlx up" }),
      ).toBeDisabled();
      await expect
        .poll(async () =>
          (await listServices(request, studyNarrator)).map(
            ({ serviceId }) => serviceId,
          ),
        )
        .toEqual([added.serviceId, "speaches"]);

      await page.reload();
      await expect(serviceNames(page)).toHaveText(["mlx", "speaches"]);
    });
  });

  test("tests voices on a chosen service from Quick Scratchpad and Voices", async ({
    page,
    request,
    studyNarrator,
  }) => {
    await withMlxAudio(async (mlx) => {
      const added = await addMlxThroughApi(request, studyNarrator, mlx);
      const mlxSpeech = () =>
        mlx
          .getState()
          .requests.filter(({ path }) => path === "/v1/audio/speech");
      const scratchpadPreview = () =>
        page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            response.url().endsWith("/api/scratchpad/preview"),
        );

      await openRoute(page, studyNarrator, "/scratchpad");
      // The service was added through the API, so reload the service list.
      await page.reload();
      await page.getByLabel("Speech service").selectOption(added.serviceId);
      await expect(page.getByLabel("Model")).toHaveValue(
        FAKE_MLX_AUDIO_MODEL_ID,
      );
      await page.getByLabel(/^Voice/u).selectOption("vivian");
      await page.getByLabel("Passage").fill("Scratchpad on MLX Audio.");
      const fromScratchpad = scratchpadPreview();
      await page.getByRole("button", { name: "Render and Play" }).click();
      const scratchpadResponse = await fromScratchpad;
      expect(scratchpadResponse.request().postDataJSON()).toMatchObject({
        serviceId: added.serviceId,
        modelId: FAKE_MLX_AUDIO_MODEL_ID,
        voiceId: "vivian",
      });
      expect(scratchpadResponse.ok()).toBe(true);
      expect(mlxSpeech()).toEqual([
        expect.objectContaining({
          model: FAKE_MLX_AUDIO_MODEL_ID,
          voice: "vivian",
          status: 200,
        }),
      ]);

      await openRoute(page, studyNarrator, "/settings/voices");
      await page.getByLabel("Speech service").selectOption(added.serviceId);
      const testSerena = page.getByRole("button", { name: /^Test serena/iu });
      await expect(testSerena).toBeEnabled();
      const fromVoices = scratchpadPreview();
      await testSerena.click();
      expect((await fromVoices).ok()).toBe(true);
      expect(mlxSpeech()).toHaveLength(2);
      expect(mlxSpeech()[1]).toMatchObject({
        model: FAKE_MLX_AUDIO_MODEL_ID,
        voice: "serena",
      });
    });
  });

  test("resolves a script voice and delivery on a named service in Project Settings", async ({
    page,
    request,
    studyNarrator,
  }) => {
    await withMlxAudio(async (mlx) => {
      const added = await addMlxThroughApi(request, studyNarrator, mlx);
      await openRoute(page, studyNarrator, "/projects");
      await page.reload();
      await page.getByRole("button", { name: "New project" }).click();
      await page.getByLabel("Project name").fill("Two services");
      await page.getByRole("button", { name: "Create project" }).click();
      await expect(
        page.getByRole("tab", { name: "Script Editor" }),
      ).toHaveAttribute("aria-selected", "true");
      await page
        .getByLabel("Script source")
        .fill(
          [
            "[speaker_x|mlx:vivian|nervous] I am on the MLX service.",
            "[speaker_y] I stay on the first service.",
          ].join("\n"),
        );

      await page.getByRole("tab", { name: "Settings" }).click();
      const service = page.getByLabel("Service for speaker x");
      await expect(service).toHaveValue(added.serviceId);
      await expect(page.getByLabel("Voice for speaker x")).toHaveValue(
        "vivian",
      );
      await expect(page.getByLabel("Service for speaker y")).toHaveValue(
        "speaches",
      );
      await expect(page.getByLabel("Voice for speaker y")).toHaveValue(
        "af_heart",
      );
      await expect(page.getByLabel("Delivery for speaker x")).toBeVisible();
      await expect(page.getByLabel("Delivery for speaker y")).toHaveCount(0);

      await page.getByLabel("Delivery for speaker x").fill("calm, warm");
      await page.getByLabel("Delivery for speaker x").press("Enter");

      const projectId =
        /projects\/([0-9a-f-]{36})/u.exec(page.url())?.[1] ?? "";
      const persisted = async () => {
        const response = await request.get(
          `${studyNarrator.baseUrl}/api/projects/${projectId}`,
        );
        const body = (await response.json()) as {
          speakerMappings: Array<{
            speakerId: string;
            serviceId?: string | null;
            voiceId: string | null;
            delivery?: string | null;
            voiceOverride?: boolean;
          }>;
        };
        const mapping = body.speakerMappings.find(
          ({ speakerId }) => speakerId === "x",
        );
        return {
          serviceId: mapping?.serviceId,
          voiceId: mapping?.voiceId,
          delivery: mapping?.delivery,
          voiceOverride: mapping?.voiceOverride,
        };
      };
      await expect.poll(persisted).toEqual({
        serviceId: added.serviceId,
        voiceId: "vivian",
        delivery: "calm, warm",
        voiceOverride: false,
      });

      await page.reload();
      await page.getByRole("tab", { name: "Settings" }).click();
      await expect(page.getByLabel("Service for speaker x")).toHaveValue(
        added.serviceId,
      );
      await expect(page.getByLabel("Voice for speaker x")).toHaveValue(
        "vivian",
      );
      await expect(page.getByLabel("Delivery for speaker x")).toHaveValue(
        "calm, warm",
      );
    });
  });
});
