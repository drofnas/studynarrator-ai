import { describe, expect, it } from "vitest";
import { dockerHostAlternative } from "./loopbackAddress.js";
import { loopbackAlternative } from "./LoopbackAddressWarning.js";

describe("dockerHostAlternative", () => {
  it.each([
    ["http://127.0.0.1:8001", "http://host.docker.internal:8001"],
    ["http://localhost:8000/v1", "http://host.docker.internal:8000/v1"],
    ["https://LOCALHOST:8443/", "https://host.docker.internal:8443"],
    ["http://127.1.2.3:9000", "http://host.docker.internal:9000"],
    ["http://[::1]:8001", "http://host.docker.internal:8001"],
    ["http://0.0.0.0:8001", "http://host.docker.internal:8001"],
    ["http://speech.localhost:8001", "http://host.docker.internal:8001"],
    ["  http://127.0.0.1:8001  ", "http://host.docker.internal:8001"],
  ])("offers the Docker host form of %s", (address, expected) => {
    // Act
    const alternative = dockerHostAlternative(address);

    // Assert
    expect(alternative).toBe(expected);
  });

  it.each([
    "",
    "127.0.0.1:8001",
    "http://host.docker.internal:8001",
    "http://192.168.1.20:8001",
    "http://mlx.test",
    "http://1270.0.0.1:8001",
    "ftp://127.0.0.1:8001",
  ])("offers nothing for %j", (address) => {
    expect(dockerHostAlternative(address)).toBeNull();
  });
});

describe("loopbackAlternative", () => {
  it("offers the Docker host form only when the server connects", () => {
    expect(loopbackAlternative("http://127.0.0.1:8001", "server")).toBe(
      "http://host.docker.internal:8001",
    );
    expect(loopbackAlternative("http://127.0.0.1:8001", "desktop")).toBeNull();
  });
});
