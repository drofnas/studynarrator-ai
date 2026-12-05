// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SpeechBackendConnection,
  SpeechCatalogDiscoveryInput,
  SpeechServiceClient,
  SpeechServiceCreateInput,
  SpeechServiceUpdateInput,
} from "@studynarrator/shared-types";
import { ConnectionProvider } from "@/features/connections/ConnectionProvider.js";
import { SpeechServicesPanel } from "./SpeechServicesPanel.js";
import {
  connectionClient,
  connectionWithTest,
  savedConnection,
  timestamp,
  voiceCatalog,
} from "./settingsTestFixtures.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mlxModelId = "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16";

function conflict(message: string): Error {
  return Object.assign(new Error(message), { code: "CONFLICT", status: 409 });
}

/** An in-memory service list that behaves like the REST service. */
function fakeServices(initial: SpeechBackendConnection[]) {
  let services = initial.map((service, position) => ({
    ...service,
    position,
  }));
  const ordered = () =>
    services.map((service, position) => ({ ...service, position }));
  const client = {
    list: vi.fn(async () => ordered()),
    create: vi.fn(async (input: SpeechServiceCreateInput) => {
      if (services.some(({ shortName }) => shortName === input.shortName))
        throw conflict("The speech service conflicts with an existing one.");
      const created: SpeechBackendConnection = {
        ...savedConnection,
        serviceId: `service-${String(services.length + 1)}`,
        shortName: input.shortName,
        backendId: input.kind,
        baseUrl: input.baseUrl,
        defaultModelId: input.defaultModelId,
        defaultVoiceId: input.defaultVoiceId,
        timeoutSeconds: input.timeoutSeconds ?? 120,
        retryCount: input.retryCount ?? 2,
        position: services.length,
      };
      services = [...services, created];
      return created;
    }),
    update: vi.fn(
      async (serviceId: string, input: SpeechServiceUpdateInput) => {
        if (
          services.some(
            (service) =>
              service.serviceId !== serviceId &&
              service.shortName === input.shortName,
          )
        )
          throw conflict("The speech service conflicts with an existing one.");
        services = services.map((service) =>
          service.serviceId === serviceId
            ? {
                ...service,
                shortName: input.shortName,
                baseUrl: input.baseUrl,
                defaultModelId: input.defaultModelId,
                defaultVoiceId: input.defaultVoiceId,
              }
            : service,
        );
        return services.find((service) => service.serviceId === serviceId)!;
      },
    ),
    remove: vi.fn(async (serviceId: string) => {
      services = services.filter((service) => service.serviceId !== serviceId);
      return ordered();
    }),
    reorder: vi.fn(async ({ serviceIds }: { serviceIds: string[] }) => {
      services = serviceIds.map((id) =>
        services.find(({ serviceId }) => serviceId === id)!,
      );
      return ordered();
    }),
    test: vi.fn(async () => connectionWithTest("connected").lastTestSummary!),
    exportDiagnostics: vi.fn(),
  } satisfies SpeechServiceClient;
  return client;
}

function renderPanel(speechServices: SpeechServiceClient) {
  const discoverSpeechCatalog = vi.fn(
    async (input: SpeechCatalogDiscoveryInput) =>
      input.kind === "mlxAudio"
        ? {
            schemaVersion: 1 as const,
            models: [
              {
                modelId: mlxModelId,
                voices: ["serena", "vivian"].map((voiceId) => ({
                  voiceId,
                  name: voiceId,
                  language: null,
                  gender: null,
                })),
              },
            ],
          }
        : {
            schemaVersion: 1 as const,
            models: [
              {
                modelId: "model-b",
                voices: [
                  {
                    voiceId: "voice-b2",
                    name: "Second",
                    language: null,
                    gender: null,
                  },
                ],
              },
            ],
          },
  );
  const connections = connectionClient({
    get: vi.fn(async () => (await speechServices.list())[0]!),
    discoverSpeechCatalog,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ConnectionProvider
        connectionClient={connections}
        speechServiceClient={speechServices}
        voiceCatalog={voiceCatalog}
      >
        <SpeechServicesPanel />
      </ConnectionProvider>
    </QueryClientProvider>,
  );
  return { discoverSpeechCatalog };
}

function serviceNames(): string[] {
  return within(screen.getByRole("list", { name: "Speech services" }))
    .getAllByRole("listitem")
    .map((item) => item.querySelector("strong")?.textContent ?? "");
}

const mlxService: SpeechBackendConnection = {
  ...savedConnection,
  serviceId: "mlx-1",
  shortName: "mlx",
  backendId: "mlxAudio",
  baseUrl: "http://127.0.0.1:9000",
  defaultModelId: mlxModelId,
  defaultVoiceId: "vivian",
  createdAt: timestamp,
};

describe("speech services settings", () => {
  it("explains the order and keeps the last service from being removed", async () => {
    renderPanel(fakeServices([savedConnection]));

    expect(
      await screen.findByText(/the first service in this list that offers/u),
    ).toBeInTheDocument();
    const remove = await screen.findByRole("button", {
      name: "Remove speaches",
    });
    expect(remove).toBeDisabled();
    expect(remove).toHaveAccessibleDescription(
      "The last speech service cannot be removed. Add another service first.",
    );
    expect(
      screen.getByRole("button", { name: "Move speaches up" }),
    ).toBeDisabled();
  });

  it("adds an MLX Audio service from its discovered catalog and tests it", async () => {
    const services = fakeServices([savedConnection]);
    const { discoverSpeechCatalog } = renderPanel(services);
    await screen.findByRole("button", { name: "Edit speaches" });

    await userEvent.click(
      screen.getByRole("button", { name: "Add speech service" }),
    );
    expect(
      screen.getByRole("heading", { name: "Add a speech service" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Kind")).toHaveValue("mlxAudio");
    expect(screen.getByLabelText("Short name")).toHaveValue("mlx");
    await userEvent.type(screen.getByLabelText("Address"), "http://mlx.test");
    await userEvent.click(
      screen.getByRole("button", { name: "Refresh catalog" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Model")).toHaveValue(mlxModelId),
    );
    expect(discoverSpeechCatalog).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "mlxAudio", baseUrl: "http://mlx.test" }),
      undefined,
    );
    await userEvent.selectOptions(screen.getByLabelText("Default Voice"), [
      "vivian",
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Add and Test" }));

    expect(
      await screen.findByText("Added mlx. Connection test: connected."),
    ).toBeInTheDocument();
    expect(services.create).toHaveBeenCalledWith({
      kind: "mlxAudio",
      shortName: "mlx",
      baseUrl: "http://mlx.test",
      defaultModelId: mlxModelId,
      defaultVoiceId: "vivian",
      timeoutSeconds: 120,
      retryCount: 2,
      responseFormat: "wav",
    });
    expect(services.test).toHaveBeenCalledWith("service-2");
    await waitFor(() => expect(serviceNames()).toEqual(["speaches", "mlx"]));
    expect(
      screen.getByRole("heading", { name: "Edit mlx (MLX Audio)" }),
    ).toBeInTheDocument();
    expect(screen.getByText("MLX Audio · supports delivery")).toBeVisible();
  });

  it("warns that a loopback address reaches the server's container", async () => {
    const services = fakeServices([savedConnection]);
    renderPanel(services);
    await userEvent.click(
      await screen.findByRole("button", { name: "Add speech service" }),
    );
    const address = screen.getByLabelText("Address");

    await userEvent.type(address, "http://127.0.0.1:8001");

    expect(address).toHaveAccessibleDescription(
      /If it runs in Docker, this address points to its own container/u,
    );
    expect(
      screen.getByText("http://host.docker.internal:8001"),
    ).toBeInTheDocument();

    await userEvent.clear(address);
    await userEvent.type(address, "http://mlx.test");

    expect(address).not.toHaveAccessibleDescription();
    expect(
      screen.queryByText(/points to its own container/u),
    ).not.toBeInTheDocument();
  });

  it("validates short names and words conflicts by operation", async () => {
    const services = fakeServices([savedConnection, mlxService]);
    renderPanel(services);
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit mlx" }),
    );
    const shortName = screen.getByLabelText("Short name");
    await userEvent.clear(shortName);
    await userEvent.type(shortName, "Bad Name");
    expect(shortName).toHaveAttribute("aria-invalid", "true");
    await userEvent.clear(shortName);
    await userEvent.type(shortName, "speaches");
    await waitFor(() =>
      expect(screen.getByLabelText("Default Voice")).toHaveValue("vivian"),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save and Test" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Another service already uses the short name speaches.",
    );
    expect(services.test).not.toHaveBeenCalled();
  });

  it("reorders services and removes one after confirmation", async () => {
    const services = fakeServices([savedConnection, mlxService]);
    renderPanel(services);
    await screen.findByRole("button", { name: "Edit mlx" });

    await userEvent.click(screen.getByRole("button", { name: "Move mlx up" }));
    expect(services.reorder).toHaveBeenCalledWith({
      serviceIds: ["mlx-1", "speaches"],
    });
    expect(
      await screen.findByText("Moved mlx up. It is now number 1 in order."),
    ).toBeInTheDocument();
    await waitFor(() => expect(serviceNames()).toEqual(["mlx", "speaches"]));

    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove speaches" }),
    );
    expect(services.remove).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove speaches" }),
    );
    expect(services.remove).toHaveBeenCalledWith("speaches");
    expect(await screen.findByText("Removed speaches.")).toBeInTheDocument();
    expect(serviceNames()).toEqual(["mlx"]);
    expect(screen.getByRole("button", { name: "Remove mlx" })).toBeDisabled();
  });

  it("reports a stale reorder in words for that operation", async () => {
    const services = fakeServices([savedConnection, mlxService]);
    services.reorder.mockRejectedValueOnce(conflict("Conflict."));
    renderPanel(services);
    await userEvent.click(
      await screen.findByRole("button", { name: "Move speaches down" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The service list changed while reordering. Reload the page and try again.",
    );
  });
});
