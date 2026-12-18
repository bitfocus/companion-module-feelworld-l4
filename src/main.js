/**
 * Módulo Companion da Feelworld L4.
 *
 * Conecta por TCP na porta 12000 (o mesmo caminho do app oficial Feelworld Live Plus) e
 * pergunta o estado em ciclo: modo + PVW e PGM a cada "intervalo"; efeito, tempo, T-bar,
 * áudio e versão a cada poucos ciclos. O protocolo está em protocolo.js.
 *
 * Variáveis principais: $(CONEXAO:pvw) e $(CONEXAO:pgm) = número da entrada (1-5) no PVW e no PGM.
 */

const net = require('net')
const { InstanceBase, InstanceStatus, Regex, combineRgb, runEntrypoint } = require('@companion-module/base')
const P = require('./protocolo')

const BRANCO = combineRgb(255, 255, 255)
const PRETO = combineRgb(0, 0, 0)
const VERMELHO = combineRgb(200, 0, 0)
const VERDE = combineRgb(0, 150, 50)
const AMARELO = combineRgb(220, 170, 0)
const CINZA = combineRgb(50, 50, 50)

const CICLOS_LENTOS = 6 // leituras secundárias a cada N ciclos
const SEM_RESPOSTA_MS = 4000 // sem nada da L4 nesse tempo -> reconecta
const ESPERA_RECONEXAO_MS = 2000
const ESPACO_MS = 20 // entre uma mensagem e outra (ver enviar())
const ESPERA_CUT_MS = 120 // PGM direto: a L4 precisa assumir o PVW novo antes do CUT

const ESTADO_VAZIO = () => ({
	modo: null,
	modoPgm: null,
	pvw: null,
	pvw2: null,
	pgm: null,
	pgm2: null,
	posicaoPip: null,
	efeito: null,
	tempo: null,
	tbar: null,
	tipoCorte: null,
	audio1Fonte: null,
	audio1Volume: null,
	audio2Fonte: null,
	audio2Volume: null,
	versao: '',
})

class FeelworldL4Instance extends InstanceBase {
	constructor(internal) {
		super(internal)
		this.socket = null
		this.buffer = Buffer.alloc(0)
		this.estado = ESTADO_VAZIO()
		this.conectado = false
		this.pollTimer = null
		this.reconexaoTimer = null
		this.posComandoTimer = null
		this.cutTimer = null
		this.fila = []
		this.filaTimer = null
		this.ciclo = 0
		this.ultimaResposta = 0
		this.ultimasVariaveis = {}
	}

	async init(config) {
		this.config = config
		this.definirTudo()
		this.conectar()
	}

	async destroy() {
		this.parar()
	}

	async configUpdated(config) {
		this.config = config
		this.definirTudo() // os nomes das entradas mudam rótulos e presets
		this.conectar()
	}

	getConfigFields() {
		const campos = [
			{
				type: 'static-text',
				id: 'info',
				width: 12,
				label: 'Feelworld L4',
				value:
					"The IP address is shown in the L4's network menu. The control port is 12000 (fixed on the device). " +
					'The module can run alongside the Feelworld Live Plus app.',
			},
			{ type: 'textinput', id: 'host', label: 'L4 IP address', width: 5, default: '192.168.3.117', regex: Regex.IP },
			{ type: 'textinput', id: 'port', label: 'Port', width: 2, default: String(P.PORTA_PADRAO), regex: Regex.PORT },
			{ type: 'number', id: 'intervalo', label: 'Poll interval (ms)', width: 5, default: 250, min: 100, max: 5000 },
			{
				type: 'static-text',
				id: 'info_nomes',
				width: 12,
				label: 'Input names',
				value: 'Used in the *_nome variables, in actions and in presets.',
			},
		]
		for (const e of P.ENTRADAS) {
			campos.push({ type: 'textinput', id: `nome${e.id}`, label: `Input ${e.id}`, width: 4, default: e.nome })
		}
		return campos
	}

	// ------------------------------------------------------------------ conexão

	parar() {
		clearInterval(this.pollTimer)
		clearTimeout(this.reconexaoTimer)
		clearTimeout(this.posComandoTimer)
		clearTimeout(this.cutTimer)
		clearTimeout(this.filaTimer)
		this.pollTimer = this.reconexaoTimer = this.posComandoTimer = this.cutTimer = this.filaTimer = null
		this.fila = []
		// a próxima resposta da L4 tem de voltar o status para Ok (ver receber())
		this.conectado = false
		if (this.socket) {
			this.socket.removeAllListeners()
			this.socket.on('error', () => {})
			this.socket.destroy()
			this.socket = null
		}
		this.buffer = Buffer.alloc(0)
	}

	conectar() {
		this.parar()
		const host = (this.config.host || '').trim()
		const port = parseInt(this.config.port, 10) || P.PORTA_PADRAO
		if (!host) {
			this.updateStatus(InstanceStatus.BadConfig, 'Enter the L4 IP address')
			return
		}
		this.updateStatus(InstanceStatus.Connecting)
		// parar() zerou `conectado`: limpa já as variáveis e o tally em vez de mostrar o estado antigo
		this.publicar()
		this.checkFeedbacks()

		const socket = new net.Socket()
		this.socket = socket
		socket.setNoDelay(true)
		socket.setKeepAlive(true, 5000)
		socket.setTimeout(5000)

		socket.on('connect', () => {
			socket.setTimeout(0)
			this.log('info', `Connected to the L4 at ${host}:${port}`)
			this.ultimaResposta = Date.now()
			this.ciclo = 0
			this.enviar(P.LER.versao())
			this.ler(true)
			const intervalo = Math.max(100, parseInt(this.config.intervalo, 10) || 250)
			this.pollTimer = setInterval(() => this.cicloLeitura(), intervalo)
		})
		socket.on('data', (dados) => this.receber(dados))
		socket.on('timeout', () => socket.destroy(new Error('connection timed out')))
		socket.on('error', (err) => {
			this.log('debug', `Connection error: ${err.message}`)
		})
		socket.on('close', () => {
			if (this.socket !== socket) return
			this.marcarDesconectado('No connection to the L4')
			this.agendarReconexao()
		})

		socket.connect(port, host)
	}

	agendarReconexao() {
		clearInterval(this.pollTimer)
		this.pollTimer = null
		clearTimeout(this.reconexaoTimer)
		this.reconexaoTimer = setTimeout(() => this.conectar(), ESPERA_RECONEXAO_MS)
	}

	marcarDesconectado(motivo) {
		if (this.conectado) this.log('warn', motivo)
		this.conectado = false
		this.updateStatus(InstanceStatus.ConnectionFailure, motivo)
		this.publicar()
		this.checkFeedbacks()
	}

	/**
	 * Põe a mensagem na fila. A L4 só responde à primeira mensagem de cada pacote TCP,
	 * então elas saem uma de cada vez, com ESPACO_MS entre elas (o Live Plus faz igual).
	 * Comandos entram na frente das leituras.
	 */
	enviar(mensagem, urgente = false) {
		if (!this.socket || this.socket.destroyed || !this.socket.writable) return false
		if (urgente) this.fila.unshift(mensagem)
		else this.fila.push(mensagem)
		if (!this.filaTimer) this.drenar()
		return true
	}

	drenar() {
		const mensagem = this.fila.shift()
		if (!mensagem || !this.socket || !this.socket.writable) {
			this.filaTimer = null
			return
		}
		this.socket.write(mensagem)
		this.filaTimer = setTimeout(() => this.drenar(), ESPACO_MS)
	}

	cicloLeitura() {
		if (Date.now() - this.ultimaResposta > SEM_RESPOSTA_MS) {
			this.marcarDesconectado('The L4 stopped responding')
			if (this.socket) this.socket.destroy()
			return
		}
		if (this.fila.length > 4) return // a L4 está atrasada: não empilhar mais leituras
		this.ciclo++
		this.ler(this.ciclo % CICLOS_LENTOS === 0)
	}

	/** Pede modo/PVW e PGM; com `tudo`, também as leituras secundárias. */
	ler(tudo) {
		const pedidos = [P.LER.modo(), P.LER.pgm()]
		if (tudo) {
			pedidos.push(P.LER.efeito(), P.LER.tempo(), P.LER.tbar(), P.LER.tipoCorte(), P.LER.audio1(), P.LER.audio2())
		}
		for (const p of pedidos) this.enviar(p)
	}

	receber(dados) {
		this.buffer = Buffer.concat([this.buffer, dados])
		if (this.buffer.length > 4096) this.buffer = this.buffer.subarray(-512)
		const { mensagens, resto } = P.separar(this.buffer)
		this.buffer = resto
		if (mensagens.length === 0) return

		this.ultimaResposta = Date.now()
		if (!this.conectado) {
			this.conectado = true
			this.updateStatus(InstanceStatus.Ok)
		}
		let mudou = false
		for (const m of mensagens) {
			const antes = JSON.stringify(this.estado)
			if (P.aplicar(this.estado, m) && JSON.stringify(this.estado) !== antes) mudou = true
		}
		if (mudou) {
			this.publicar()
			this.checkFeedbacks()
		}
	}

	/** Manda um comando e lê o estado logo depois, para as variáveis acompanharem rápido. */
	comando(...mensagens) {
		if (!this.conectado) {
			this.log('warn', 'Command ignored: L4 not connected')
			return
		}
		// urgente fura a fila pela frente: inverte para manter a ordem pedida
		for (const m of [...mensagens].reverse()) this.enviar(m, true)
		clearTimeout(this.posComandoTimer)
		this.posComandoTimer = setTimeout(() => this.ler(true), 150)
	}

	// ------------------------------------------------------------------ nomes e variáveis

	nomeEntrada(id) {
		if (!id) return ''
		const padrao = P.ENTRADAS.find((e) => e.id === id)?.nome ?? `Input ${id}`
		const nome = (this.config?.[`nome${id}`] || '').trim()
		return nome || padrao
	}

	opcoesEntradas() {
		return P.ENTRADAS.map((e) => ({ id: e.id, label: `${e.id} - ${this.nomeEntrada(e.id)}` }))
	}

	publicar() {
		const e = this.estado
		const c = this.conectado
		const modo = P.MODOS.find((m) => m.id === e.modo)
		const audio = (id) => P.FONTES_AUDIO.find((f) => f.id === id)?.nome ?? ''
		const v = {
			conectado: c ? 'yes' : 'no',
			pvw: c && e.pvw ? e.pvw : '',
			pgm: c && e.pgm ? e.pgm : '',
			pvw_nome: c ? this.nomeEntrada(e.pvw) : '',
			pgm_nome: c ? this.nomeEntrada(e.pgm) : '',
			pvw2: c && e.pvw2 ? e.pvw2 : '',
			pgm2: c && e.pgm2 ? e.pgm2 : '',
			pvw2_nome: c ? this.nomeEntrada(e.pvw2) : '',
			pgm2_nome: c ? this.nomeEntrada(e.pgm2) : '',
			modo: c && modo ? modo.nome : '',
			modo_pgm: c ? (P.MODOS.find((m) => m.id === e.modoPgm)?.nome ?? '') : '',
			posicao_pip: c && e.posicaoPip !== null ? e.posicaoPip + 1 : '',
			efeito: c && e.efeito !== null ? e.efeito + 1 : '',
			tempo: c && e.tempo !== null ? e.tempo : '',
			tbar: c && e.tbar !== null ? e.tbar : '',
			tipo_corte: c && e.tipoCorte !== null ? (e.tipoCorte === 1 ? 'A↔B' : 'A→B') : '',
			audio1_fonte: c ? audio(e.audio1Fonte) : '',
			audio1_volume: c && e.audio1Volume !== null ? e.audio1Volume : '',
			audio2_fonte: c ? audio(e.audio2Fonte) : '',
			audio2_volume: c && e.audio2Volume !== null ? e.audio2Volume : '',
			versao: e.versao,
		}
		const alteradas = {}
		for (const [k, valor] of Object.entries(v)) {
			if (this.ultimasVariaveis[k] !== valor) alteradas[k] = valor
		}
		if (Object.keys(alteradas).length) {
			this.ultimasVariaveis = v
			this.setVariableValues(alteradas)
		}
	}

	// ------------------------------------------------------------------ definições

	definirTudo() {
		this.definirVariaveis()
		this.definirAcoes()
		this.definirFeedbacks()
		this.definirPresets()
		this.ultimasVariaveis = {}
		this.publicar()
	}

	definirVariaveis() {
		this.setVariableDefinitions([
			{ variableId: 'pvw', name: 'PVW: input number (1-5)' },
			{ variableId: 'pgm', name: 'PGM: input number (1-5)' },
			{ variableId: 'pvw_nome', name: 'PVW: input name' },
			{ variableId: 'pgm_nome', name: 'PGM: input name' },
			{ variableId: 'pvw2', name: 'PVW: 2nd layer input (PIP window / Key fill)' },
			{ variableId: 'pgm2', name: 'PGM: 2nd layer input (PIP window / Key fill)' },
			{ variableId: 'pvw2_nome', name: 'PVW: 2nd layer input name' },
			{ variableId: 'pgm2_nome', name: 'PGM: 2nd layer input name' },
			{ variableId: 'modo', name: 'PVW mode (Main / PIP / Key)' },
			{ variableId: 'modo_pgm', name: 'PGM mode (Main / PIP / Key)' },
			{ variableId: 'posicao_pip', name: 'PIP position (1-5)' },
			{ variableId: 'efeito', name: 'Transition effect (1-13)' },
			{ variableId: 'tempo', name: 'Transition time (s)' },
			{ variableId: 'tbar', name: 'T-bar position (0-100)' },
			{ variableId: 'tipo_corte', name: 'Switching type (A→B copies PVW / A↔B swaps PVW and PGM)' },
			{ variableId: 'audio1_fonte', name: 'Main audio: source' },
			{ variableId: 'audio1_volume', name: 'Main audio: volume (0-100)' },
			{ variableId: 'audio2_fonte', name: 'Secondary audio: source' },
			{ variableId: 'audio2_volume', name: 'Secondary audio: volume (0-100)' },
			{ variableId: 'conectado', name: 'Connected (yes/no)' },
			{ variableId: 'versao', name: 'L4 firmware version' },
		])
	}

	/** Troca a fonte do PVW respeitando o modo atual (no PIP/Key mantém a 2ª camada). */
	mensagemPvw(entrada) {
		const e = this.estado
		if (e.modo === 1) return P.ENVIAR.pip(entrada, e.pvw2 || entrada)
		if (e.modo === 2) return P.ENVIAR.key(entrada, e.pvw2 || entrada)
		return P.ENVIAR.pvwPrincipal(entrada)
	}

	definirAcoes() {
		const entradas = this.opcoesEntradas()
		const campoEntrada = { type: 'dropdown', id: 'entrada', label: 'Input', default: 1, choices: entradas }
		const campoCanal = {
			type: 'dropdown',
			id: 'canal',
			label: 'Audio channel',
			default: 0,
			choices: [
				{ id: 0, label: 'Main' },
				{ id: 1, label: 'Secondary' },
			],
		}
		const tempos = []
		for (let s = 0.5; s <= 5; s += 0.5) tempos.push({ id: s, label: `${s} s` })

		this.setActionDefinitions({
			pvw: {
				name: 'PVW: select input',
				description: 'In PIP/Key mode, changes the main layer and keeps the 2nd layer',
				options: [campoEntrada],
				callback: (a) => this.comando(this.mensagemPvw(Number(a.options.entrada))),
			},
			pvw2: {
				name: 'PVW: select 2nd layer input (PIP/Key)',
				options: [campoEntrada],
				callback: (a) => {
					const e = this.estado
					const entrada = Number(a.options.entrada)
					if (e.modo === 1) this.comando(P.ENVIAR.pip(e.pvw || 1, entrada))
					else if (e.modo === 2) this.comando(P.ENVIAR.key(e.pvw || 1, entrada))
					else this.log('warn', 'The 2nd layer only exists in PIP and Key modes')
				},
			},
			pgm_direto: {
				name: 'PGM direct (puts the input on PVW and cuts)',
				options: [campoEntrada],
				callback: (a) => {
					this.comando(this.mensagemPvw(Number(a.options.entrada)))
					clearTimeout(this.cutTimer)
					this.cutTimer = setTimeout(() => {
						this.cutTimer = null
						this.comando(P.ENVIAR.cut())
					}, ESPERA_CUT_MS)
				},
			},
			cut: { name: 'CUT', options: [], callback: () => this.comando(P.ENVIAR.cut()) },
			auto: { name: 'AUTO (transition with effect)', options: [], callback: () => this.comando(P.ENVIAR.auto()) },
			modo: {
				name: 'PVW mode (Main / PIP / Key)',
				description: 'Sets the mode on PVW; it goes to air with CUT or AUTO',
				options: [
					{
						type: 'dropdown',
						id: 'modo',
						label: 'Mode',
						default: 0,
						choices: P.MODOS.map((m) => ({ id: m.id, label: m.nome })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.modo(Number(a.options.modo))),
			},
			posicao_pip: {
				name: 'PIP: window position',
				options: [
					{
						type: 'dropdown',
						id: 'posicao',
						label: "Position (order of the L4's icons)",
						default: 0,
						choices: [0, 1, 2, 3, 4].map((i) => ({ id: i, label: `Position ${i + 1}` })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.posicaoPip(Number(a.options.posicao))),
			},
			efeito: {
				name: 'Transition effect',
				options: [
					{
						type: 'dropdown',
						id: 'efeito',
						label: "Effect (order of the L4's effect panel)",
						default: 0,
						choices: Array.from({ length: P.NUM_EFEITOS }, (_, i) => ({ id: i, label: `Effect ${i + 1}` })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.efeito(Number(a.options.efeito))),
			},
			tempo: {
				name: 'Transition time',
				options: [{ type: 'dropdown', id: 'tempo', label: 'Time', default: 1, choices: tempos }],
				callback: (a) => this.comando(P.ENVIAR.tempo(Number(a.options.tempo))),
			},
			tbar: {
				name: 'T-bar: position',
				options: [
					{ type: 'number', id: 'posicao', label: 'Position (0-100)', default: 0, min: 0, max: 100, range: true },
				],
				callback: (a) => this.comando(P.ENVIAR.tbar(Number(a.options.posicao))),
			},
			tipo_corte: {
				name: 'Switching type (A/B buttons in Live Plus)',
				options: [
					{
						type: 'dropdown',
						id: 'tipo',
						label: 'Type',
						default: 0,
						choices: [
							{ id: 0, label: 'A→B: PGM takes PVW, PVW stays the same' },
							{ id: 1, label: 'A↔B: swaps PVW and PGM' },
						],
					},
				],
				callback: (a) => this.comando(P.ENVIAR.tipoCorte(Number(a.options.tipo))),
			},
			audio_fonte: {
				name: 'Audio: source',
				options: [
					campoCanal,
					{
						type: 'dropdown',
						id: 'fonte',
						label: 'Source',
						default: 5,
						choices: P.FONTES_AUDIO.map((f) => ({ id: f.id, label: f.nome })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.audioFonte(Number(a.options.canal), Number(a.options.fonte))),
			},
			audio_volume: {
				name: 'Audio: volume',
				options: [
					campoCanal,
					{ type: 'number', id: 'volume', label: 'Volume (0-100)', default: 80, min: 0, max: 100, range: true },
				],
				callback: (a) => this.comando(P.ENVIAR.audioVolume(Number(a.options.canal), Number(a.options.volume))),
			},
		})
	}

	definirFeedbacks() {
		const entradas = this.opcoesEntradas()
		const campoEntrada = { type: 'dropdown', id: 'entrada', label: 'Input', default: 1, choices: entradas }
		const campoCamada = {
			type: 'checkbox',
			id: 'segunda',
			label: 'Also count the 2nd layer (PIP window / Key fill)',
			default: true,
		}
		this.setFeedbackDefinitions({
			no_pgm: {
				type: 'boolean',
				name: 'Input on PGM (red tally)',
				defaultStyle: { bgcolor: VERMELHO, color: BRANCO },
				options: [campoEntrada, campoCamada],
				callback: (f) => {
					const e = this.estado
					const n = Number(f.options.entrada)
					return this.conectado && (e.pgm === n || (f.options.segunda && e.pgm2 === n))
				},
			},
			no_pvw: {
				type: 'boolean',
				name: 'Input on PVW (green tally)',
				defaultStyle: { bgcolor: VERDE, color: BRANCO },
				options: [campoEntrada, campoCamada],
				callback: (f) => {
					const e = this.estado
					const n = Number(f.options.entrada)
					return this.conectado && (e.pvw === n || (f.options.segunda && e.pvw2 === n))
				},
			},
			modo: {
				type: 'boolean',
				name: 'Current mode (PVW or PGM)',
				defaultStyle: { bgcolor: AMARELO, color: PRETO },
				options: [
					{
						type: 'dropdown',
						id: 'barramento',
						label: 'Bus',
						default: 'pvw',
						choices: [
							{ id: 'pvw', label: 'PVW' },
							{ id: 'pgm', label: 'PGM' },
						],
					},
					{
						type: 'dropdown',
						id: 'modo',
						label: 'Mode',
						default: 0,
						choices: P.MODOS.map((m) => ({ id: m.id, label: m.nome })),
					},
				],
				callback: (f) => {
					const atual = f.options.barramento === 'pgm' ? this.estado.modoPgm : this.estado.modo
					return this.conectado && atual === Number(f.options.modo)
				},
			},
			efeito: {
				type: 'boolean',
				name: 'Current transition effect',
				defaultStyle: { bgcolor: AMARELO, color: PRETO },
				options: [
					{
						type: 'dropdown',
						id: 'efeito',
						label: 'Effect',
						default: 0,
						choices: Array.from({ length: P.NUM_EFEITOS }, (_, i) => ({ id: i, label: `Effect ${i + 1}` })),
					},
				],
				callback: (f) => this.conectado && this.estado.efeito === Number(f.options.efeito),
			},
			desconectado: {
				type: 'boolean',
				name: 'L4 disconnected',
				defaultStyle: { bgcolor: CINZA, color: combineRgb(150, 150, 150) },
				options: [],
				callback: () => !this.conectado,
			},
		})
	}

	definirPresets() {
		const presets = {}
		const estilo = (texto, extra = {}) => ({
			text: texto,
			size: '14',
			color: BRANCO,
			bgcolor: PRETO,
			...extra,
		})
		const desconectado = { feedbackId: 'desconectado', options: {}, style: { bgcolor: CINZA, color: combineRgb(150, 150, 150) } }

		for (const e of P.ENTRADAS) {
			const nome = this.nomeEntrada(e.id)
			presets[`pvw_${e.id}`] = {
				type: 'button',
				category: 'PVW',
				name: `PVW ${nome}`,
				style: estilo(`PVW\\n${nome}`),
				steps: [{ down: [{ actionId: 'pvw', options: { entrada: e.id } }], up: [] }],
				feedbacks: [
					{ feedbackId: 'no_pgm', options: { entrada: e.id, segunda: false }, style: { bgcolor: VERMELHO, color: BRANCO } },
					{ feedbackId: 'no_pvw', options: { entrada: e.id, segunda: false }, style: { bgcolor: VERDE, color: BRANCO } },
					desconectado,
				],
			}
			presets[`pgm_${e.id}`] = {
				type: 'button',
				category: 'PGM direct',
				name: `PGM ${nome}`,
				style: estilo(`PGM\\n${nome}`),
				steps: [{ down: [{ actionId: 'pgm_direto', options: { entrada: e.id } }], up: [] }],
				feedbacks: [
					{ feedbackId: 'no_pgm', options: { entrada: e.id, segunda: false }, style: { bgcolor: VERMELHO, color: BRANCO } },
					desconectado,
				],
			}
		}

		presets.cut = {
			type: 'button',
			category: 'Transition',
			name: 'CUT',
			style: estilo('CUT', { size: '24', bgcolor: combineRgb(90, 0, 0) }),
			steps: [{ down: [{ actionId: 'cut', options: {} }], up: [] }],
			feedbacks: [desconectado],
		}
		presets.auto = {
			type: 'button',
			category: 'Transition',
			name: 'AUTO',
			style: estilo(`AUTO\\n$(${this.label}:tempo) s`, { size: '18', bgcolor: combineRgb(90, 60, 0) }),
			steps: [{ down: [{ actionId: 'auto', options: {} }], up: [] }],
			feedbacks: [desconectado],
		}
		for (let i = 0; i < P.NUM_EFEITOS; i++) {
			presets[`efeito_${i}`] = {
				type: 'button',
				category: 'Transition',
				name: `Effect ${i + 1}`,
				style: estilo(`EFFECT\\n${i + 1}`),
				steps: [{ down: [{ actionId: 'efeito', options: { efeito: i } }], up: [] }],
				feedbacks: [{ feedbackId: 'efeito', options: { efeito: i }, style: { bgcolor: AMARELO, color: PRETO } }],
			}
		}
		for (const s of [0.5, 1, 2, 3, 5]) {
			presets[`tempo_${s}`] = {
				type: 'button',
				category: 'Transition',
				name: `Time ${s} s`,
				style: estilo(`TIME\\n${s} s`),
				steps: [{ down: [{ actionId: 'tempo', options: { tempo: s } }], up: [] }],
				feedbacks: [],
			}
		}
		for (const m of P.MODOS) {
			presets[`modo_${m.id}`] = {
				type: 'button',
				category: 'Mode',
				name: `Mode ${m.nome}`,
				style: estilo(m.nome.toUpperCase()),
				steps: [{ down: [{ actionId: 'modo', options: { modo: m.id } }], up: [] }],
				feedbacks: [
					{ feedbackId: 'modo', options: { barramento: 'pvw', modo: m.id }, style: { bgcolor: AMARELO, color: PRETO } },
				],
			}
		}
		presets.status = {
			type: 'button',
			category: 'Status',
			name: 'Current PVW / PGM',
			style: estilo(`PVW $(${this.label}:pvw)\\nPGM $(${this.label}:pgm)`, { size: '18' }),
			steps: [{ down: [], up: [] }],
			feedbacks: [desconectado],
		}
		this.setPresetDefinitions(presets)
	}
}

runEntrypoint(FeelworldL4Instance, [])
