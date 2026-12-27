# Third-party notices

MathMover's original source code is licensed under the MIT License. Third-party
software, runtime assets, fonts, icons, and other bundled materials remain under
their own licenses and terms.

This file highlights the principal bundled components. It does not replace the
license text distributed with each dependency.

## GeoGebra

MathMover uses and redistributes GeoGebra web runtime assets in its desktop
application. GeoGebra's applications are free for non-commercial use. Commercial
use requires a separate license from GeoGebra.

- Website: https://www.geogebra.org/
- Commercial licensing: contact the GeoGebra partnerships team

The MIT License in this repository applies only to MathMover's original code. It
does not grant any additional rights to GeoGebra software, trademarks, or other
third-party assets.

## Bundled application components

- Electron: MIT
- electron-sparkle-updater: MIT (macOS update bridge)
- Sparkle: MIT and bundled third-party notices, distributed inside Sparkle.framework (macOS updates)
- Node.js: MIT
- Next.js: MIT
- React: MIT
- Pi Agent Core, Pi AI and Pi Schema (`@earendil-works`): MIT, https://github.com/earendil-works/pi
- Model Context Protocol SDK: MIT
- `ws`: MIT
- Tailwind CSS: MIT
- Radix UI: MIT
- assistant-ui: MIT
- KaTeX: MIT
- Lucide: ISC
- Zustand: MIT
- GSAP: GreenSock's applicable license terms
- `@mathmover/dsh-runtime`: Apache-2.0, derived from DeepSeek Harness components

Claude Code, Codex, and dsh are not bundled by MathMover. Users install and use
those tools under their respective licenses and account terms.

## Updating this file

Before changing the bundled dependency set or distributing a commercial build,
review the direct and transitive dependency license files and update this notice.
The license metadata shipped with each npm package and the upstream project's
license file are authoritative.
