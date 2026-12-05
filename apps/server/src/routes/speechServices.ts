import { Router, type RequestHandler } from "express";
import {
  ConnectionTestSummarySchema,
  RedactedConnectionDiagnosticsSchema,
  SpeechBackendConnectionSchema,
  SpeechServiceCollectionSchema,
  SpeechServiceCreateInputSchema,
  SpeechServiceIdSchema,
  SpeechServiceReorderInputSchema,
  SpeechServiceUpdateInputSchema,
  type SpeechServiceClient,
} from "@studynarrator/shared-types";
import { asyncHandler } from "../asyncHandler.js";

/**
 * Ordered speech-service management (ADR 0003). `PUT /api/speech-services/order`
 * is registered before the `:serviceId` routes so it is never read as an ID.
 */
export function createSpeechServicesRouter(
  speechServices: SpeechServiceClient | undefined,
  persistenceUnavailable: RequestHandler,
  router: Router = Router(),
): Router {
  if (!speechServices) {
    router.get("/api/speech-services", persistenceUnavailable);
    router.post("/api/speech-services", persistenceUnavailable);
    router.put("/api/speech-services/order", persistenceUnavailable);
    router.put("/api/speech-services/:serviceId", persistenceUnavailable);
    router.delete("/api/speech-services/:serviceId", persistenceUnavailable);
    router.post("/api/speech-services/:serviceId/test", persistenceUnavailable);
    router.get(
      "/api/speech-services/:serviceId/diagnostics",
      persistenceUnavailable,
    );
    return router;
  }
  router.get(
    "/api/speech-services",
    asyncHandler(async (_request, response) => {
      response.json(
        SpeechServiceCollectionSchema.parse(await speechServices.list()),
      );
    }),
  );
  router.post(
    "/api/speech-services",
    asyncHandler(async (request, response) => {
      response
        .status(201)
        .json(
          SpeechBackendConnectionSchema.parse(
            await speechServices.create(
              SpeechServiceCreateInputSchema.parse(request.body),
            ),
          ),
        );
    }),
  );
  router.put(
    "/api/speech-services/order",
    asyncHandler(async (request, response) => {
      response.json(
        SpeechServiceCollectionSchema.parse(
          await speechServices.reorder(
            SpeechServiceReorderInputSchema.parse(request.body),
          ),
        ),
      );
    }),
  );
  router.put(
    "/api/speech-services/:serviceId",
    asyncHandler(async (request, response) => {
      const serviceId = SpeechServiceIdSchema.parse(request.params.serviceId);
      response.json(
        SpeechBackendConnectionSchema.parse(
          await speechServices.update(
            serviceId,
            SpeechServiceUpdateInputSchema.parse(request.body),
          ),
        ),
      );
    }),
  );
  router.delete(
    "/api/speech-services/:serviceId",
    asyncHandler(async (request, response) => {
      response.json(
        SpeechServiceCollectionSchema.parse(
          await speechServices.remove(
            SpeechServiceIdSchema.parse(request.params.serviceId),
          ),
        ),
      );
    }),
  );
  router.post(
    "/api/speech-services/:serviceId/test",
    asyncHandler(async (request, response) => {
      response.json(
        ConnectionTestSummarySchema.parse(
          await speechServices.test(
            SpeechServiceIdSchema.parse(request.params.serviceId),
          ),
        ),
      );
    }),
  );
  router.get(
    "/api/speech-services/:serviceId/diagnostics",
    asyncHandler(async (request, response) => {
      response.json(
        RedactedConnectionDiagnosticsSchema.parse(
          await speechServices.exportDiagnostics(
            SpeechServiceIdSchema.parse(request.params.serviceId),
          ),
        ),
      );
    }),
  );
  return router;
}
