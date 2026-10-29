# companion-module-feelworld-l4

Bitfocus Companion module for the **Feelworld L4** video switcher (HDMI 1-4 + SDI inputs,
PIP and Key), controlled over the LAN.

Feelworld publishes no protocol documentation for the L4. The protocol (TCP port 12000) was
read from Feelworld's own **Live Plus** Windows control software (UDP 11000 is only used to
discover the switcher on the network).

Tested with firmware V1.0.24.

> The module user interface (action, feedback and variable names) is in **Brazilian
> Portuguese**. This help file is bilingual.

## What it controls

PVW input (main layer and 2nd layer for PIP/Key), PGM direct, CUT, AUTO, PVW mode
(Main / PIP / Key), PIP position, transition effect and time, T-bar, A→B / A↔B switching type,
audio source and volume. Feedbacks for PGM/PVW tally (optionally counting the 2nd layer),
current mode, current effect and connection lost; variables for PVW/PGM input number and
name, 2nd layer, modes, effect, time, T-bar, audio and firmware version; ready-made buttons.

See [companion/HELP.md](companion/HELP.md) for the full reference.

## Development

```
npm install
npm run check      # official module checker
npm run package    # builds the .tgz
node testar.js 192.168.0.50   # talks to a real L4, without Companion
```

## Licence

MIT — see [LICENSE](LICENSE).

---

by Hugo Correa
