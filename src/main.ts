import {
  App,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  SecretComponent,
  Setting,
  TFile,
} from "obsidian";
import { hostedRelay, relayOrigin, webOrigin } from "./relay";
import { Review } from "./review";

interface Connection {
  origin: string;
  secret: string;
}

export default class WeftRevisions extends Plugin {
  connection: Connection = { origin: hostedRelay, secret: "" };
  private review?: Review;
  private setup?: Modal;

  async onload() {
    const saved = (await this.loadData()) as Partial<Connection> | null;
    if (typeof saved?.origin === "string") {
      try {
        this.connection = {
          origin: relayOrigin(saved.origin),
          secret: typeof saved.secret === "string" ? saved.secret : "",
        };
      } catch {
        new Notice("The saved Weft relay address is invalid. Reconnect before comparing PDFs.");
      }
    }
    this.addSettingTab(new ConnectionTab(this.app, this));
    this.addCommand({
      id: "carry-handwriting",
      name: "Carry handwriting into the current PDF",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension.toLowerCase() !== "pdf") return false;
        if (!checking) this.openReview(file);
        return true;
      },
    });
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFile && file.extension.toLowerCase() === "pdf")
          menu.addItem((item) =>
            item
              .setTitle("Carry handwriting from Weft")
              .setIcon("file-pen-line")
              .onClick(() => this.openReview(file)),
          );
      }),
    );
  }

  openReview(file: TFile, configure = false) {
    const key = this.connection.secret && this.app.secretStorage.getSecret(this.connection.secret);
    if (!key || configure) {
      this.review?.close();
      this.setup?.close();
      const setup = new Modal(this.app);
      this.setup = setup;
      setup.setTitle("Connect to Weft");
      const controls = setup.contentEl.createDiv();
      renderConnection(controls, connectionRows(this));
      new Setting(setup.contentEl).addButton((button) =>
        button
          .setButtonText("Continue")
          .setCta()
          .onClick(() => {
            if (
              !this.connection.secret ||
              !this.app.secretStorage.getSecret(this.connection.secret)
            ) {
              new Notice("Select your Weft API key first.");
              return;
            }
            setup.close();
            this.openReview(file);
          }),
      );
      setup.onClose = () => {
        this.setup = undefined;
        setup.contentEl.empty();
      };
      setup.open();
      return;
    }
    this.review?.close();
    this.review = new Review(
      this.app,
      file,
      this.connection.origin,
      key,
      () => this.openReview(file, true),
      () => {
        this.review = undefined;
      },
    );
    this.review.open();
  }

  async configure(connection: Connection) {
    this.review?.close();
    this.connection = connection;
    await this.saveData(connection);
  }

  onunload() {
    this.setup?.close();
    this.review?.close();
  }
}

class ConnectionTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: WeftRevisions,
  ) {
    super(app, plugin);
  }

  getSettingDefinitions(): ConnectionRow[] {
    return connectionRows(this.plugin);
  }

  // Obsidian 1.11 and 1.12 render settings imperatively.
  display() {
    renderConnection(this.containerEl, this.getSettingDefinitions());
  }
}

interface ConnectionRow {
  name: string;
  desc: string;
  render(setting: Setting): void;
}

function renderConnection(host: HTMLElement, rows: readonly ConnectionRow[]) {
  host.empty();
  for (const row of rows) row.render(new Setting(host).setName(row.name).setDesc(row.desc));
}

function connectionRows(plugin: WeftRevisions): ConnectionRow[] {
  let secretRow: Setting | undefined;
  function renderSecret(setting: Setting) {
    secretRow = setting;
    const { origin, secret } = plugin.connection;
    const web = webOrigin(origin);
    setting.descEl.empty();
    setting.descEl.appendText("Unlock your library and create a key in ");
    setting.descEl.createEl("a", {
      text: "Devices and API keys",
      href: web + "/settings#devices",
      attr: { target: "_blank", rel: "noopener" },
    });
    setting.descEl.appendText(
      ". Link the key here using Obsidian’s secret storage. It gives this plugin read and edit access.",
    );
    setting.controlEl.empty();
    new SecretComponent(plugin.app, setting.controlEl).setValue(secret).onChange(async (id) => {
      if (plugin.connection.origin === origin) await plugin.configure({ origin, secret: id ?? "" });
    });
  }
  return [
    {
      name: "Weft relay",
      desc: "For a self-hosted relay, enter its HTTPS origin and choose Apply before linking a key.",
      render(setting) {
        let input = plugin.connection.origin;
        setting
          .addText((field) =>
            field.setValue(input).onChange((value) => {
              input = value.trim();
            }),
          )
          .addButton((button) =>
            button.setButtonText("Apply").onClick(async () => {
              try {
                const origin = relayOrigin(input);
                if (origin !== plugin.connection.origin) {
                  await plugin.configure({ origin, secret: "" });
                  if (secretRow) renderSecret(secretRow);
                }
              } catch {
                new Notice("Enter an HTTPS relay origin, or use HTTP on localhost.");
              }
            }),
          );
      },
    },
    { name: "Weft API key", desc: "Select the secret for this relay.", render: renderSecret },
  ];
}
