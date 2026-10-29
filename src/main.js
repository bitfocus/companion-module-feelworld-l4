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
					'O IP aparece no menu de rede da L4. A porta de controle é a 12000 (fixa no aparelho). ' +
					'Funciona junto com o app Feelworld Live Plus, se precisar.',
			},
			{ type: 'textinput', id: 'host', label: 'IP da L4', width: 5, default: '192.168.3.117', regex: Regex.IP },
			{ type: 'textinput', id: 'port', label: 'Porta', width: 2, default: String(P.PORTA_PADRAO), regex: Regex.PORT },
			{ type: 'number', id: 'intervalo', label: 'Ler o estado a cada (ms)', width: 5, default: 250, min: 100, max: 5000 },
			{
				type: 'static-text',
				id: 'info_nomes',
				width: 12,
				label: 'Nomes das entradas',
				value: 'Usados nas variáveis *_nome, nas ações e nos botões prontos (presets).',
			},
		]
		for (const e of P.ENTRADAS) {
			campos.push({ type: 'textinput', id: `nome${e.id}`, label: `Entrada ${e.id}`, width: 4, default: e.nome })
		}
		return campos
	}

	// ------------------------------------------------------------------ conexão

	parar() {
		clearInterval(this.pollTimer)
		clearTimeout(this.reconexaoTimer)
		clearTimeout(this.posComandoTimer)
		clearTimeout(this.filaTimer)
		this.pollTimer = this.reconexaoTimer = this.posComandoTimer = this.filaTimer = null
		this.fila = []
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
			this.updateStatus(InstanceStatus.BadConfig, 'Informe o IP da L4')
			return
		}
		this.updateStatus(InstanceStatus.Connecting)

		const socket = new net.Socket()
		this.socket = socket
		socket.setNoDelay(true)
		socket.setKeepAlive(true, 5000)
		socket.setTimeout(5000)

		socket.on('connect', () => {
			socket.setTimeout(0)
			this.log('info', `Conectado à L4 em ${host}:${port}`)
			this.ultimaResposta = Date.now()
			this.ciclo = 0
			this.enviar(P.LER.versao())
			this.ler(true)
			const intervalo = Math.max(100, parseInt(this.config.intervalo, 10) || 250)
			this.pollTimer = setInterval(() => this.cicloLeitura(), intervalo)
		})
		socket.on('data', (dados) => this.receber(dados))
		socket.on('timeout', () => socket.destroy(new Error('tempo esgotado ao conectar')))
		socket.on('error', (err) => {
			this.log('debug', `Erro na conexão: ${err.message}`)
		})
		socket.on('close', () => {
			if (this.socket !== socket) return
			this.marcarDesconectado('Sem conexão com a L4')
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
			this.marcarDesconectado('A L4 parou de responder')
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
			this.log('warn', 'Comando ignorado: L4 desconectada')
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
		const padrao = P.ENTRADAS.find((e) => e.id === id)?.nome ?? `Entrada ${id}`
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
			conectado: c ? 'sim' : 'não',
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
			{ variableId: 'pvw', name: 'PVW: número da entrada (1-5)' },
			{ variableId: 'pgm', name: 'PGM: número da entrada (1-5)' },
			{ variableId: 'pvw_nome', name: 'PVW: nome da entrada' },
			{ variableId: 'pgm_nome', name: 'PGM: nome da entrada' },
			{ variableId: 'pvw2', name: 'PVW: entrada da 2ª camada (janela do PIP / recorte do Key)' },
			{ variableId: 'pgm2', name: 'PGM: entrada da 2ª camada (janela do PIP / recorte do Key)' },
			{ variableId: 'pvw2_nome', name: 'PVW: nome da 2ª camada' },
			{ variableId: 'pgm2_nome', name: 'PGM: nome da 2ª camada' },
			{ variableId: 'modo', name: 'Modo do PVW (Principal / PIP / Key)' },
			{ variableId: 'modo_pgm', name: 'Modo do PGM (Principal / PIP / Key)' },
			{ variableId: 'posicao_pip', name: 'Posição do PIP (1-5)' },
			{ variableId: 'efeito', name: 'Efeito de transição (1-13)' },
			{ variableId: 'tempo', name: 'Tempo da transição (s)' },
			{ variableId: 'tbar', name: 'Posição da T-bar (0-100)' },
			{ variableId: 'tipo_corte', name: 'Tipo de troca (A→B copia o PVW / A↔B troca PVW e PGM)' },
			{ variableId: 'audio1_fonte', name: 'Áudio principal: fonte' },
			{ variableId: 'audio1_volume', name: 'Áudio principal: volume (0-100)' },
			{ variableId: 'audio2_fonte', name: 'Áudio secundário: fonte' },
			{ variableId: 'audio2_volume', name: 'Áudio secundário: volume (0-100)' },
			{ variableId: 'conectado', name: 'Conectado (sim/não)' },
			{ variableId: 'versao', name: 'Firmware da L4' },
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
		const campoEntrada = { type: 'dropdown', id: 'entrada', label: 'Entrada', default: 1, choices: entradas }
		const campoCanal = {
			type: 'dropdown',
			id: 'canal',
			label: 'Canal de áudio',
			default: 0,
			choices: [
				{ id: 0, label: 'Principal' },
				{ id: 1, label: 'Secundário' },
			],
		}
		const tempos = []
		for (let s = 0.5; s <= 5; s += 0.5) tempos.push({ id: s, label: `${s.toLocaleString('pt-BR')} s` })

		this.setActionDefinitions({
			pvw: {
				name: 'PVW: escolher entrada',
				description: 'No PIP/Key troca a camada principal e mantém a 2ª',
				options: [campoEntrada],
				callback: (a) => this.comando(this.mensagemPvw(Number(a.options.entrada))),
			},
			pvw2: {
				name: 'PVW: escolher entrada da 2ª camada (PIP/Key)',
				options: [campoEntrada],
				callback: (a) => {
					const e = this.estado
					const entrada = Number(a.options.entrada)
					if (e.modo === 1) this.comando(P.ENVIAR.pip(e.pvw || 1, entrada))
					else if (e.modo === 2) this.comando(P.ENVIAR.key(e.pvw || 1, entrada))
					else this.log('warn', 'A 2ª camada só existe nos modos PIP e Key')
				},
			},
			pgm_direto: {
				name: 'PGM direto (põe no PVW e dá CUT)',
				options: [campoEntrada],
				callback: (a) => {
					this.comando(this.mensagemPvw(Number(a.options.entrada)))
					// a L4 precisa assumir o PVW novo antes do CUT
					setTimeout(() => this.comando(P.ENVIAR.cut()), 120)
				},
			},
			cut: { name: 'CUT', options: [], callback: () => this.comando(P.ENVIAR.cut()) },
			auto: { name: 'AUTO (transição com efeito)', options: [], callback: () => this.comando(P.ENVIAR.auto()) },
			modo: {
				name: 'Modo do PVW (Principal / PIP / Key)',
				description: 'Monta o modo no PVW; vai ao ar com CUT ou AUTO',
				options: [
					{
						type: 'dropdown',
						id: 'modo',
						label: 'Modo',
						default: 0,
						choices: P.MODOS.map((m) => ({ id: m.id, label: m.nome })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.modo(Number(a.options.modo))),
			},
			posicao_pip: {
				name: 'PIP: posição da janela',
				options: [
					{
						type: 'dropdown',
						id: 'posicao',
						label: 'Posição (ordem dos ícones da L4)',
						default: 0,
						choices: [0, 1, 2, 3, 4].map((i) => ({ id: i, label: `Posição ${i + 1}` })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.posicaoPip(Number(a.options.posicao))),
			},
			efeito: {
				name: 'Efeito de transição',
				options: [
					{
						type: 'dropdown',
						id: 'efeito',
						label: 'Efeito (ordem do painel da L4)',
						default: 0,
						choices: Array.from({ length: P.NUM_EFEITOS }, (_, i) => ({ id: i, label: `Efeito ${i + 1}` })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.efeito(Number(a.options.efeito))),
			},
			tempo: {
				name: 'Tempo da transição',
				options: [{ type: 'dropdown', id: 'tempo', label: 'Tempo', default: 1, choices: tempos }],
				callback: (a) => this.comando(P.ENVIAR.tempo(Number(a.options.tempo))),
			},
			tbar: {
				name: 'T-bar: posição',
				options: [
					{ type: 'number', id: 'posicao', label: 'Posição (0-100)', default: 0, min: 0, max: 100, range: true },
				],
				callback: (a) => this.comando(P.ENVIAR.tbar(Number(a.options.posicao))),
			},
			tipo_corte: {
				name: 'Tipo de troca (botões A/B do Live Plus)',
				options: [
					{
						type: 'dropdown',
						id: 'tipo',
						label: 'Tipo',
						default: 0,
						choices: [
							{ id: 0, label: 'A→B: o PGM recebe o PVW, o PVW fica igual' },
							{ id: 1, label: 'A↔B: troca PVW e PGM' },
						],
					},
				],
				callback: (a) => this.comando(P.ENVIAR.tipoCorte(Number(a.options.tipo))),
			},
			audio_fonte: {
				name: 'Áudio: fonte',
				options: [
					campoCanal,
					{
						type: 'dropdown',
						id: 'fonte',
						label: 'Fonte',
						default: 5,
						choices: P.FONTES_AUDIO.map((f) => ({ id: f.id, label: f.nome })),
					},
				],
				callback: (a) => this.comando(P.ENVIAR.audioFonte(Number(a.options.canal), Number(a.options.fonte))),
			},
			audio_volume: {
				name: 'Áudio: volume',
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
		const campoEntrada = { type: 'dropdown', id: 'entrada', label: 'Entrada', default: 1, choices: entradas }
		const campoCamada = {
			type: 'checkbox',
			id: 'segunda',
			label: 'Contar também a 2ª camada (janela do PIP / recorte do Key)',
			default: true,
		}
		this.setFeedbackDefinitions({
			no_pgm: {
				type: 'boolean',
				name: 'Entrada no PGM (tally vermelho)',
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
				name: 'Entrada no PVW (tally verde)',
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
				name: 'Modo atual (PVW ou PGM)',
				defaultStyle: { bgcolor: AMARELO, color: PRETO },
				options: [
					{
						type: 'dropdown',
						id: 'barramento',
						label: 'Barramento',
						default: 'pvw',
						choices: [
							{ id: 'pvw', label: 'PVW' },
							{ id: 'pgm', label: 'PGM' },
						],
					},
					{
						type: 'dropdown',
						id: 'modo',
						label: 'Modo',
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
				name: 'Efeito de transição atual',
				defaultStyle: { bgcolor: AMARELO, color: PRETO },
				options: [
					{
						type: 'dropdown',
						id: 'efeito',
						label: 'Efeito',
						default: 0,
						choices: Array.from({ length: P.NUM_EFEITOS }, (_, i) => ({ id: i, label: `Efeito ${i + 1}` })),
					},
				],
				callback: (f) => this.conectado && this.estado.efeito === Number(f.options.efeito),
			},
			desconectado: {
				type: 'boolean',
				name: 'L4 desconectada',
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
				category: 'PGM direto',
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
			category: 'Transição',
			name: 'CUT',
			style: estilo('CUT', { size: '24', bgcolor: combineRgb(90, 0, 0) }),
			steps: [{ down: [{ actionId: 'cut', options: {} }], up: [] }],
			feedbacks: [desconectado],
		}
		presets.auto = {
			type: 'button',
			category: 'Transição',
			name: 'AUTO',
			style: estilo(`AUTO\\n$(${this.label}:tempo) s`,{ size: '18', bgcolor: combineRgb(90, 60, 0) }),
			steps: [{ down: [{ actionId: 'auto', options: {} }], up: [] }],
			feedbacks: [desconectado],
		}
		for (let i = 0; i < P.NUM_EFEITOS; i++) {
			presets[`efeito_${i}`] = {
				type: 'button',
				category: 'Transição',
				name: `Efeito ${i + 1}`,
				style: estilo(`EFEITO\\n${i + 1}`),
				steps: [{ down: [{ actionId: 'efeito', options: { efeito: i } }], up: [] }],
				feedbacks: [{ feedbackId: 'efeito', options: { efeito: i }, style: { bgcolor: AMARELO, color: PRETO } }],
			}
		}
		for (const s of [0.5, 1, 2, 3, 5]) {
			presets[`tempo_${s}`] = {
				type: 'button',
				category: 'Transição',
				name: `Tempo ${s} s`,
				style: estilo(`TEMPO\\n${s.toLocaleString('pt-BR')} s`),
				steps: [{ down: [{ actionId: 'tempo', options: { tempo: s } }], up: [] }],
				feedbacks: [],
			}
		}
		for (const m of P.MODOS) {
			presets[`modo_${m.id}`] = {
				type: 'button',
				category: 'Modo',
				name: `Modo ${m.nome}`,
				style: estilo(m.nome.toUpperCase()),
				steps: [{ down: [{ actionId: 'modo', options: { modo: m.id } }], up: [] }],
				feedbacks: [
					{ feedbackId: 'modo', options: { barramento: 'pvw', modo: m.id }, style: { bgcolor: AMARELO, color: PRETO } },
				],
			}
		}
		presets.status = {
			type: 'button',
			category: 'Estado',
			name: 'PVW / PGM atuais',
			style: estilo(`PVW $(${this.label}:pvw)\\nPGM $(${this.label}:pgm)`,{ size: '18' }),
			steps: [{ down: [], up: [] }],
			feedbacks: [desconectado],
		}
		this.setPresetDefinitions(presets)
	}
}

runEntrypoint(FeelworldL4Instance, [])
