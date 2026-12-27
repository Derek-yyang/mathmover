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
- Pi Agent Core, Pi AI, Pi Schema and Pi Telemetry (`@earendil-works`): MIT, https://github.com/earendil-works/pi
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

## Pi and the TypeBox code included in Pi Schema

Pi Agent Core and Pi AI © Mario Zechner. Pi Schema and Pi Telemetry © their respective contributors.
TypeBox Copyright (c) 2017-2026 Haydn Paterson.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Updating this file

Before changing the bundled dependency set or distributing a commercial build,
review the direct and transitive dependency license files and update this notice.
The license metadata shipped with each npm package and the upstream project's
license file are authoritative.
