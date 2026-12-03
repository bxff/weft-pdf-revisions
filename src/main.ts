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
import { hostedRelay, relayOrigin } from "./relay";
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
              .setIcon("pen-line")
              .onClick(() => this.openReview(file)),
          );
      }),
    );
  }

  openReview(file: TFile) {
    const key = this.connection.secret && this.app.secretStorage.getSecret(this.connection.secret);
    if (!key) {
      this.setup?.close();
      const setup = new Modal(this.app);
      this.setup = setup;
      setup.setTitle("Connect to Weft");
      const controls = setup.contentEl.createDiv();
      const display = () => connectionSettings(this.app, controls, this, display);
      display();
      new Setting(setup.contentEl).addButton((button) =>
        button
          .setButtonText("Continue")
          .setCta()
          .onClick(() => {
            if (!this.app.secretStorage.getSecret(this.connection.secret)) {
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
    this.review = new Review(this.app, file, this.connection.origin, key, () => {
      this.review = undefined;
    });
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

  display() {
    connectionSettings(this.app, this.containerEl, this.plugin, () => this.display());
  }
}

function connectionSettings(
  app: App,
  host: HTMLElement,
  plugin: WeftRevisions,
  redraw: () => void,
) {
  host.empty();
  const current = plugin.connection;
  const web = current.origin === hostedRelay ? "https://weft.page" : current.origin;
  let input = current.origin;
  new Setting(host)
    .setName("Weft relay")
    .setDesc("Use the hosted relay or enter your self-hosted relay origin.")
    .addText((field) =>
      field.setValue(input).onChange((value) => {
        input = value.trim();
      }),
    )
    .addButton((button) =>
      button.setButtonText("Apply").onClick(async () => {
        try {
          const origin = relayOrigin(input);
          if (origin !== current.origin) await plugin.configure({ origin, secret: "" });
          redraw();
        } catch {
          new Notice("Enter an HTTPS relay origin, or use HTTP on localhost.");
        }
      }),
    );
  const setting = new Setting(host).setName("Weft API key");
  setting.descEl.appendText("Create a key in ");
  setting.descEl.createEl("a", {
    text: "Weft access settings",
    href: web + "/settings/keys",
    attr: { target: "_blank", rel: "noopener" },
  });
  setting.descEl.appendText(" and select it from Obsidian’s secret storage.");
  new SecretComponent(app, setting.controlEl).setValue(current.secret).onChange(async (id) => {
    if (plugin.connection.origin === current.origin)
      await plugin.configure({ origin: current.origin, secret: id ?? "" });
  });
}
