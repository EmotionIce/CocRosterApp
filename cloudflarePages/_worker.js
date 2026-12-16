import core from "./worker-core.js";
import { guideResponse } from "../guides.mjs";

export { CloudflarePublicationCoordinator } from "./worker-core.js";

export default {
  fetch(request, env, ctx) {
    return guideResponse(request) ?? core.fetch(request, env, ctx);
  },
};
