// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SYSTEM_TIMING,
  type ConnectionTestSummary,
  type PersistenceClient,
  type SpeechBackendConnectionClient,
} from "@studynarrator/shared-types";
import { App } from "@/app/App.js";

const timestamp = "2026-08-12T12:00:00.000Z";
const emptyConnection = {
  serviceId: "speaches",
  shortName: "speaches",
  position: 0,
  backendId: "speaches" as const,
  baseUrl: null,
  suppliedUrlForm: "unconfigured" as const,
  configured: false,
  defaultModelId: null,
  defaultVoiceId: null,
  timeoutSeconds: 120,
  retryCount: 2,
  responseFormat: "wav" as const,
  lastTestedAt: null,
  lastSuccessfulTestAt: null,
  lastTestSummary: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const connectedSummary: ConnectionTestSummary = {
  schemaVersion: 1,
  overall: "connected",
  testedAt: timestamp,
  httpStatus: 200,
  stages: [
    "url",
    "dns",
    "tcp",
    "http",
    "authentication",
    "model",
    "voice",
    "audio",
  ].map((stage) => ({
    stage: stage as ConnectionTestSummary["stages"][number]["stage"],
    status: "pass",
    code: `${stage}-pass`,
    message: "Passed.",
    durationMs: 1,
  })),
  availableModelIds: ["model-z", "model-a"],
  availableVoiceIds: ["voice-z", "voice-a"],
};
const persistence = {
  projects: {
    list: vi.fn(async () => []),
    create: vi.fn(),
    get: vi.fn(),
    replace: vi.fn(),
    duplicate: vi.fn(),
    delete: vi.fn(),
  },
  settings: {
    getPacing: vi.fn(async () => DEFAULT_SYSTEM_TIMING),
    updatePacing: vi.fn(),
  },
  globalLexicon: {
    list: vi.fn(async () => ({ builtIns: [], custom: [] })),
    setBuiltInEnabled: vi.fn(),
    replaceCustom: vi.fn(),
    reimportBuiltIns: vi.fn(),
  },
  preferences: {
    getIgnoredDiagnostics: vi.fn(async () => []),
    replaceIgnoredDiagnostics: vi.fn(),
  },
} as unknown as PersistenceClient;
const voiceCatalog = {
  get: vi.fn(async (modelId: string) => ({
    schemaVersion: 1 as const,
    modelId,
    entries:
      modelId === "model-z"
        ? [
            {
              voiceId: "voice-z",
              label: "First Voice — English — voice-z",
              enabled: true,
              favorite: false,
              language: "English",
              locale: "en-US",
              accent: null,
              category: null,
              style: null,
              sampleText: null,
            },
            {
              voiceId: "voice-y",
              label: "Favorite Voice — English — voice-y",
              enabled: true,
              favorite: true,
              language: "English",
              locale: "en-GB",
              accent: null,
              category: null,
              style: null,
              sampleText: null,
            },
            {
              voiceId: "voice-x",
              label: "British Voice — English — voice-x",
              enabled: true,
              favorite: false,
              language: "English",
              locale: "en-GB",
              accent: null,
              category: null,
              style: null,
              sampleText: null,
            },
          ]
        : [
            {
              voiceId: "voice-a",
              label: "Catalog Other",
              enabled: true,
              favorite: false,
              language: "French",
              locale: "fr-FR",
              accent: null,
              category: null,
              style: null,
              sampleText: null,
            },
          ],
  })),
  replace: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function client() {
  let onboardingCompletedAt: string | null = null;
  return {
    get: vi.fn(async () => emptyConnection),
    update: vi.fn<SpeechBackendConnectionClient["update"]>(async (input) => ({
      ...emptyConnection,
      ...input,
      timeoutSeconds: input.timeoutSeconds ?? emptyConnection.timeoutSeconds,
      retryCount: input.retryCount ?? emptyConnection.retryCount,
      responseFormat: input.responseFormat ?? emptyConnection.responseFormat,
      suppliedUrlForm: "root" as const,
      configured: true,
      baseUrl: input.baseUrl ?? null,
    })),
    test: vi.fn(async () => connectedSummary),
    discoverSpeechCatalog: vi.fn(async () => ({
      schemaVersion: 1 as const,
      models: [
        {
          modelId: "model-z",
          voices: [
            {
              voiceId: "voice-z",
              name: "VOICE-Z",
              language: null,
              gender: null,
            },
            {
              voiceId: "voice-y",
              name: "voice-y",
              language: null,
              gender: null,
            },
            {
              voiceId: "voice-x",
              name: "voice-x",
              language: null,
              gender: null,
            },
          ],
        },
        {
          modelId: "model-a",
          voices: [
            {
              voiceId: "voice-a",
              name: "Other Voice",
              language: null,
              gender: null,
            },
          ],
        },
      ],
    })),
    exportDiagnostics: vi.fn(),
    getSetupState: vi.fn(async () => ({
      onboardingCompletedAt,
      client: "web" as const,
    })),
    completeOnboarding: vi.fn(async () => {
      onboardingCompletedAt = timestamp;
      return { onboardingCompletedAt, client: "web" as const };
    }),
  } satisfies SpeechBackendConnectionClient;
}

function renderApp(
  connection: SpeechBackendConnectionClient,
  route = "/projects",
) {
  const speechCache = {
    status: vi.fn(async () => ({
      contractVersion: 1 as const,
      entryCount: 0,
      totalBytes: 0,
      lastUsedAt: null,
      sessionHits: 0,
      sessionMisses: 0,
      sessionWrites: 0,
      sessionCorruptMisses: 0,
      inFlight: 0,
      projectRenders: null,
    })),
    clearAll: vi.fn(),
    clearProject: vi.fn(),
    clearEntry: vi.fn(),
  };
  return render(
    <MemoryRouter initialEntries={[route]}>
      <App
        analyzer={{ analyze: vi.fn() }}
        client={{ diagnostics: vi.fn() }}
        persistence={persistence}
        connection={connection}
        voiceCatalog={voiceCatalog}
        scratchpad={{ preview: vi.fn() }}
        projectPreview={{ preview: vi.fn() }}
        speechCache={speechCache}
        scriptGeneration={{
          previewPrompt: vi.fn(),
          exportPrompt: vi.fn(),
          exportSkillPackage: vi.fn(),
        }}
      />
    </MemoryRouter>,
  );
}

describe("connection onboarding", () => {
  it("discovers a draft and preselects the first returned model and voice", async () => {
    const connection = client();
    renderApp(connection, "/onboarding");
    expect(
      await screen.findByRole("heading", {
        name: "Connect the voice workshop",
      }),
    ).toBeInTheDocument();

    await userEvent.type(
      screen.getByLabelText("Speaches address"),
      "http://127.0.0.1:8000",
    );
    await userEvent.click(screen.getByRole("button", { name: "Load catalog" }));
    expect(await screen.findByLabelText("Model")).toHaveValue("model-z");
    expect(screen.getByLabelText("Default Voice")).toHaveValue("voice-z");
    expect(
      await screen.findByRole("option", {
        name: "First Voice (voice-z | en-US)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Favorite Voice (voice-y | en-GB)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "British Voice (voice-x | en-GB)" }),
    ).toBeInTheDocument();
    expect(
      [
        ...screen.getByLabelText("Default Voice").querySelectorAll("optgroup"),
      ].map(({ label }) => label),
    ).toEqual(["Favorites", "en-US", "en-GB"]);
    expect(connection.update).not.toHaveBeenCalled();

    await userEvent.selectOptions(screen.getByLabelText("Model"), "model-a");
    expect(screen.getByLabelText("Default Voice")).toHaveValue("voice-a");
    expect(
      await screen.findByRole("option", {
        name: "Other Voice (voice-a | fr-FR)",
      }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Save and Test" }),
    );
    await waitFor(() =>
      expect(connection.update).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: "http://127.0.0.1:8000",
          defaultModelId: "model-a",
          defaultVoiceId: "voice-a",
        }),
      ),
    );
    expect(connection.test).toHaveBeenCalledOnce();
    expect(
      await screen.findByRole(
        "heading",
        { name: "Projects" },
        { timeout: 5_000 },
      ),
    ).toBeInTheDocument();
  });

  it("invalidates the loaded catalog when the address changes", async () => {
    const connection = client();
    renderApp(connection, "/onboarding");
    const address = await screen.findByLabelText("Speaches address");
    await userEvent.type(address, "http://127.0.0.1:8000");
    await userEvent.click(screen.getByRole("button", { name: "Load catalog" }));
    expect(await screen.findByLabelText("Model")).toBeInTheDocument();
    await userEvent.type(address, "1");
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
  });

  it("suggests the Docker host for a loopback Speaches address", async () => {
    const connection = client();
    renderApp(connection, "/onboarding");
    const address = await screen.findByLabelText("Speaches address");

    await userEvent.type(address, "http://localhost:8000");

    expect(address).toHaveAccessibleDescription(
      /points to its own container.*http:\/\/host\.docker\.internal:8000/u,
    );
    await userEvent.clear(address);
    await userEvent.type(address, "http://speaches.test:8000");
    expect(address).not.toHaveAccessibleDescription();
  });

  it("persists Continue offline without configuring a server", async () => {
    const connection = client();
    renderApp(connection, "/onboarding");
    await userEvent.click(
      await screen.findByRole("button", { name: "Continue offline" }),
    );
    expect(connection.completeOnboarding).toHaveBeenCalledOnce();
    expect(connection.update).not.toHaveBeenCalled();
    expect(
      await screen.findByRole(
        "heading",
        { name: "Projects" },
        { timeout: 5_000 },
      ),
    ).toBeInTheDocument();
  });
});
