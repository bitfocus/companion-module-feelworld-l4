## Feelworld L4

Controls the **Feelworld L4** video switcher (inputs HDMI 1–4 and SDI, PIP and Key) over the
LAN, on TCP port 12000. It works alongside Feelworld's Live Plus app if you need both.
Tested with firmware V1.0.24.

> The action, feedback and variable names below are in Brazilian Portuguese. An English
> summary comes first; the full reference is in the Portuguese section.

### Configuration (English)

- **IP da L4** (host): shown in the L4's network menu
- **Porta** (port): `12000`, fixed on the device
- **Ler o estado a cada (ms)** (poll interval): 250 ms by default
- **Nomes das entradas** (input names): used in the `*_nome` variables, actions and presets

### What it controls (English)

- **Switching**: PVW input, PVW input of the 2nd layer (PIP window / Key fill), PGM direct
  (puts it on PVW and cuts), CUT, AUTO (transition with effect), T-bar position, switching
  type (A→B: PGM takes PVW; A↔B: swaps PVW and PGM).
- **Mode**: PVW mode (Main / PIP / Key) and PIP position.
- **Transition**: effect 1–13 (panel order) and time 0.5–5 s.
- **Audio**: source (HDMI 1–4, SDI, AFV) and volume of the main and secondary channels.
- **Feedbacks**: input on PGM (red tally), input on PVW (green tally) — optionally counting the
  2nd layer —, current mode (PVW or PGM), current effect, L4 disconnected.
- **Variables**: `pvw`, `pgm` (1–5), `pvw_nome`, `pgm_nome`, `pvw2`, `pgm2`, `pvw2_nome`,
  `pgm2_nome`, `modo`, `modo_pgm`, `posicao_pip`, `efeito`, `tempo`, `tbar`, `tipo_corte`,
  `audio1_fonte`, `audio1_volume`, `audio2_fonte`, `audio2_volume`, `conectado`, `versao`.
- **Presets**: PVW and PGM per input with tally, CUT, AUTO, effects, times, modes and a status
  button.

---

### Configuração

O IP aparece no menu de rede da L4. A porta de controle é a **12000**, fixa no aparelho. Os
nomes das entradas que você digitar aparecem nas variáveis `*_nome`, nas ações e nos botões
prontos.

### Ações

| Ação | O que faz |
|---|---|
| PVW: escolher entrada | entrada 1–5 no preview |
| PVW: escolher entrada da 2ª camada | janela do PIP ou recorte do Key |
| PGM direto | põe no PVW e dá CUT |
| CUT / AUTO | corte seco ou transição com efeito |
| Modo do PVW | Principal, PIP ou Key |
| PIP: posição da janela | posições 1–5, na ordem dos ícones da L4 |
| Efeito de transição / Tempo da transição | efeito 1–13 e tempo de 0,5 a 5 s |
| T-bar: posição | 0 a 100 |
| Tipo de troca | A→B (o PGM recebe o PVW) ou A↔B (troca PVW e PGM), como no Live Plus |
| Áudio: fonte / volume | canal principal ou secundário |

### Feedbacks

- **Entrada no PGM** (tally vermelho) e **Entrada no PVW** (tally verde) — com a opção de
  contar também a 2ª camada
- **Modo atual** (PVW ou PGM), **Efeito de transição atual**
- **L4 desconectada**

### Variáveis

`pvw`, `pgm` (1–5), `pvw_nome`, `pgm_nome`, `pvw2`, `pgm2`, `pvw2_nome`, `pgm2_nome`, `modo`,
`modo_pgm`, `posicao_pip`, `efeito`, `tempo`, `tbar`, `tipo_corte`, `audio1_fonte`,
`audio1_volume`, `audio2_fonte`, `audio2_volume`, `conectado`, `versao`.

Exemplo de texto de botão: `PGM $(l4:pgm_nome)` (troque `l4` pelo nome da sua conexão).

### Presets

**PVW**, **PGM direto**, **Transição**, **Modo** e **Estado**, já com o tally ligado.

---

by Hugo Correa
