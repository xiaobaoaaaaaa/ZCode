import { createRoot } from "react-dom/client";
import type { IBroadcastService, IServiceAccessor } from "@zcode/services";
import type { IPlatformService } from "@zcode/shared";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { TabStoreProvider } from "@/store/TabStoreProvider.js";
import { StoreContext } from "@/store/StoreProvider.js";
import { createZCodeStore } from "@/store/index.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { LexicalChatInput } from "@/LexicalChatInput.js";
import "@/styles.css";

const params = new URLSearchParams(location.search);
const broadcastService = {
  send: async () => {},
  onMessage: () => ({ dispose() {} }),
} as unknown as IBroadcastService;
const store = createZCodeStore(broadcastService);
const services = {
  broadcastService,
  settingService: { get: async () => ({}) },
  zcodeAgentService: { onAgentRuntimeRestarted: () => ({ dispose() {} }) },
  subagentsService: { list: async () => ({ agents: [], capability: null }) },
  skillsService: { list: async () => ({ skills: [] }) },
} as unknown as IServiceAccessor;
createRoot(document.getElementById("root")!).render(
  <ServiceProvider services={services}>
    <StoreContext.Provider value={store}>
      <ZCodeIntlProvider initialLocale="zh-CN">
        <TabStoreProvider>
          <PlatformProvider platform={{} as IPlatformService}>
            <LexicalChatInput
              workspacePath=""
              taskId={null}
              enableMentionPanel={false}
              compactPlaceholder={params.has("mobile")}
              placeholder="继续输入"
              tabCompletion={params.has("none") ? undefined : "检查修改？"}
              onSubmit={() => {
                throw new Error("采纳追问不应提交");
              }}
            />
          </PlatformProvider>
        </TabStoreProvider>
      </ZCodeIntlProvider>
    </StoreContext.Provider>
  </ServiceProvider>,
);
