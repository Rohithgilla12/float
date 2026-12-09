# Contributing to Float

Thank you for considering a contribution to Float.

## Development Setup

1. **Prerequisites** (development is macOS only):
   - macOS with the Xcode Command Line Tools
   - [Node.js](https://nodejs.org) 20+
   - [Rust](https://rustup.rs) 1.92+ (the `rust-version` in `src-tauri/Cargo.toml`)

2. **Clone & Install** your fork:
   ```bash
   git clone https://github.com/<you>/float.git
   cd float
   npm install
   ```

3. **Start Local Development**:
   ```bash
   npm run tauri dev
   ```

4. **Run the Checks CI Runs**:
   ```bash
   npm test && npm run build
   cd src-tauri && cargo clippy --all-targets -- -D warnings && cargo test
   ```

## Code Guidelines & Craft Standards

Float follows the **Emil Kowalski Design Engineering philosophy** and **Impeccable** craft principles:
- **Zero-Latency Interactions:** Do not add artificial animation delays to keyboard-initiated actions (`⌥Space`, `⌘K`, typing).
- **Physical Springs:** Prefer critically damped springs (`cubic-bezier(0.16, 1, 0.3, 1)`) over generic linear easings.
- **Audio Haptics:** Any new sensory audio feedback must be synthesized via the Web Audio API without external file dependencies.
- **High-Contrast Theming:** All UI components must support the 6 built-in themes, including the light themes Catppuccin Latte and Editorial Paper.

## Pull Request Process

1. Fork the repository and create your branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```
2. Commit your changes with meaningful commit messages.
3. Make sure the checks in step 4 pass without errors or warnings.
4. Open a Pull Request on GitHub describing your motivation and changes.
