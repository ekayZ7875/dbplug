import process from "node:process";
import pc from "picocolors";
import ora from "ora";

const ICONS_UNICODE = {
  info: "i",
  step: "->",
  success: "✓",
  warn: "!",
  error: "x",
  bullet: "•"
};

const ICONS_ASCII = {
  info: "i",
  step: ">",
  success: "+",
  warn: "!",
  error: "x",
  bullet: "-"
};

function supportsUnicode() {
  const term = String(process.env.TERM || "").toLowerCase();
  return process.platform !== "win32" || term.includes("xterm") || term.includes("vscode");
}

function useColor() {
  return !process.env.NO_COLOR;
}

function icon(name) {
  const set = supportsUnicode() ? ICONS_UNICODE : ICONS_ASCII;
  return set[name] || "";
}

function colorize(level, text) {
  if (!useColor()) {
    return text;
  }

  if (level === "info") {
    return pc.blue(text);
  }
  if (level === "step") {
    return pc.cyan(text);
  }
  if (level === "success") {
    return pc.green(text);
  }
  if (level === "warn") {
    return pc.yellow(text);
  }
  if (level === "error") {
    return pc.red(text);
  }
  if (level === "dim") {
    return pc.dim(text);
  }
  return text;
}

function log(level, message) {
  const prefix = colorize(level, `${icon(level)} `);
  process.stdout.write(`${prefix}${message}\n`);
}

export const ui = {
  section(title) {
    process.stdout.write(`\n${colorize("step", title)}\n`);
  },

  info(message) {
    log("info", message);
  },

  step(message) {
    log("step", message);
  },

  success(message) {
    log("success", message);
  },

  warn(message) {
    log("warn", message);
  },

  error(message) {
    log("error", message);
  },

  bullet(message) {
    process.stdout.write(`${colorize("dim", `${icon("bullet")} `)}${message}\n`);
  },

  hint(message) {
    process.stdout.write(`${colorize("dim", "hint: ")}${message}\n`);
  },

  async runStep(text, fn) {
    const spinnerEnabled = process.stdout.isTTY && !process.env.CI;
    if (!spinnerEnabled) {
      this.step(text);
      return fn();
    }

    const spinner = ora({ text, isSilent: false }).start();
    try {
      const result = await fn();
      spinner.succeed(text);
      return result;
    } catch (error) {
      spinner.fail(text);
      throw error;
    }
  }
};
