import type { ServiceSchema } from "moleculer";
import ApiGateway, { type ApiSettingsSchema } from "moleculer-web";

/** HTTP gateway. Exposes the actions that define a `rest` property under /api. */
const ApiService: ServiceSchema<ApiSettingsSchema> = {
  name: "api",
  mixins: [ApiGateway],

  settings: {
    port: Number(process.env.PORT ?? 3000),
    routes: [
      {
        path: "/api",
        autoAliases: true,
        // Only the generated aliases are reachable, not every action by name
        mappingPolicy: "restrict",
        bodyParsers: { json: true },
      },
    ],
  },
};

export default ApiService;
