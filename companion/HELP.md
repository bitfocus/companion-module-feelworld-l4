## Feelworld L4

Controls the **Feelworld L4** video switcher (inputs HDMI 1–4 and SDI, PIP and Key) over the
LAN, on TCP port 12000. It works alongside Feelworld's Live Plus app if you need both.
Tested with firmware V1.0.24.

### Configuration

- **L4 IP address**: shown in the L4's network menu
- **Port**: `12000`, fixed on the device
- **Poll interval (ms)**: 250 ms by default
- **Input names**: used in the `*_nome` variables, in actions and in presets

### Actions

| Action | What it does |
|---|---|
| PVW: select input | input 1–5 on preview (in PIP/Key, changes the main layer) |
| PVW: select 2nd layer input | PIP window or Key fill |
| PGM direct | puts the input on PVW and cuts |
| CUT / AUTO | straight cut or transition with effect |
| PVW mode | Main, PIP or Key (goes to air with CUT or AUTO) |
| PIP: window position | positions 1–5, in the order of the L4's icons |
| Transition effect / Transition time | effect 1–13 (panel order) and time 0.5–5 s |
| T-bar: position | 0 to 100 |
| Switching type | A→B (PGM takes PVW) or A↔B (swaps PVW and PGM), as in Live Plus |
| Audio: source / volume | main or secondary channel; HDMI 1–4, SDI, AFV, AUX or Off |

### Feedbacks

- **Input on PGM** (red tally) and **Input on PVW** (green tally), optionally counting the
  2nd layer
- **Current mode** (PVW or PGM bus), **Current transition effect**
- **L4 disconnected**

### Variables

| Variable | Value |
|---|---|
| `pvw`, `pgm` | input number on PVW / PGM (1–5) |
| `pvw_nome`, `pgm_nome` | input name on PVW / PGM |
| `pvw2`, `pgm2`, `pvw2_nome`, `pgm2_nome` | 2nd layer input (PIP window / Key fill) |
| `modo`, `modo_pgm` | mode of the PVW / PGM bus (Main, PIP, Key) |
| `posicao_pip` | PIP position (1–5) |
| `efeito`, `tempo`, `tbar` | transition effect (1–13), time (s), T-bar (0–100) |
| `tipo_corte` | switching type (A→B or A↔B) |
| `audio1_fonte`, `audio1_volume` | main audio source and volume |
| `audio2_fonte`, `audio2_volume` | secondary audio source and volume |
| `conectado` | `yes` / `no` |
| `versao` | L4 firmware version |

Example button text: `PGM $(l4:pgm_nome)` (replace `l4` with your connection's name).

### Presets

**PVW**, **PGM direct**, **Transition**, **Mode** and **Status**, with tally already set up.

---

by Hugo Correa
