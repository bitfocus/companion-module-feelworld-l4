/**
 * Protocolo da Feelworld L4 pela rede (o mesmo do app oficial "Feelworld Live Plus").
 * Não é documentado: foi lido do código do Live Plus para Windows 0.2.4 e conferido numa L4
 * de firmware V1.0.24.
 *
 * TCP na porta 12000. Cada mensagem (ida e volta) é:
 *   A5 E9 LEN SUB 00 00 00 CMD [dados...] CS
 *   - LEN  = tamanho total - 4 (5 sem dados)
 *   - SUB  = 01 quase sempre (02 na posição da T-bar)
 *   - CS   = complemento de 1 da soma dos bytes de E9 até o último dado, só o byte baixo
 * Para LER, manda-se a mensagem sem dados (ou só com o seletor); a L4 responde com o mesmo CMD.
 */

const PORTA_PADRAO = 12000

const CMD = {
	MODO: 0x10, // modo + fontes do PVW (o que a L4 chama de "PST")
	AUDIO: 0x11,
	RESOLUCAO: 0x20,
	TEMPO: 0x30, // tempo da transição (dado 00) / AUTO (dado 01)
	TBAR: 0x31,
	EFEITO: 0x32,
	TIPO_CORTE: 0x33,
	CUT: 0x34,
	VERSAO: 0x40,
	PGM: 0x50,
}

// 00..04 no protocolo = entradas 1..5 da L4
const ENTRADAS = [
	{ id: 1, codigo: 0x00, nome: 'HDMI 1' },
	{ id: 2, codigo: 0x01, nome: 'HDMI 2' },
	{ id: 3, codigo: 0x02, nome: 'HDMI 3' },
	{ id: 4, codigo: 0x03, nome: 'HDMI 4' },
	{ id: 5, codigo: 0x04, nome: 'SDI' },
]

const MODOS = [
	{ id: 0, nome: 'Principal' },
	{ id: 1, nome: 'PIP' },
	{ id: 2, nome: 'Key' },
]

// fonte de áudio do canal principal/secundário (mesma lista do Live Plus)
const FONTES_AUDIO = [
	{ id: 0, nome: 'HDMI 1' },
	{ id: 1, nome: 'HDMI 2' },
	{ id: 2, nome: 'HDMI 3' },
	{ id: 3, nome: 'HDMI 4' },
	{ id: 4, nome: 'SDI' },
	{ id: 5, nome: 'AFV (segue o vídeo)' },
	{ id: 6, nome: 'Desligado' },
	{ id: 7, nome: 'Entrada de áudio (AUX)' },
]

const NUM_EFEITOS = 13 // 00..0C, a ordem é a do painel de efeitos da L4

function checksum(corpo) {
	let soma = 0
	for (const b of corpo) soma += b
	return ~soma & 0xff
}

/** Monta a mensagem: montar(CMD.MODO, [0x00, 0x02]) -> A5 E9 07 01 00 00 00 10 00 02 CS */
function montar(cmd, dados = [], sub = 0x01) {
	const corpo = [0xe9, 5 + dados.length, sub, 0x00, 0x00, 0x00, cmd, ...dados]
	return Buffer.from([0xa5, ...corpo, checksum(corpo)])
}

/**
 * Separa as mensagens que chegam juntas ou picadas pelo TCP.
 * Devolve {mensagens: [{cmd, sub, dados}], resto: Buffer}.
 */
function separar(buffer) {
	const mensagens = []
	let i = 0
	while (i < buffer.length) {
		if (buffer[i] !== 0xa5) {
			i++
			continue
		}
		if (buffer.length - i < 3) break
		if (buffer[i + 1] !== 0xe9) {
			i++
			continue
		}
		const total = buffer[i + 2] + 4
		if (total < 9) {
			i++
			continue
		}
		if (buffer.length - i < total) break
		const msg = buffer.subarray(i, i + total)
		if (checksum(msg.subarray(1, total - 1)) === msg[total - 1]) {
			mensagens.push({ cmd: msg[7], sub: msg[3], dados: Buffer.from(msg.subarray(8, total - 1)) })
			i += total
		} else {
			i++
		}
	}
	return { mensagens, resto: Buffer.from(buffer.subarray(i)) }
}

/** Código do protocolo (00..04) -> número da entrada (1..5); null se vazio/desconhecido. */
function entradaDoCodigo(codigo) {
	const e = ENTRADAS.find((x) => x.codigo === codigo)
	return e ? e.id : null
}

/**
 * Aplica uma resposta da L4 ao estado. Devolve true se reconheceu a mensagem.
 * Os formatos variam com o modo (Principal 2 dados, PIP 6, Key 10/12).
 */
function aplicar(estado, { cmd, sub, dados }) {
	switch (cmd) {
		case CMD.MODO:
			if (dados.length === 4) {
				// resposta à troca de camada do Key: só as fontes
				estado.pvw = entradaDoCodigo(dados[2])
				estado.pvw2 = entradaDoCodigo(dados[3])
				return true
			}
			if (dados.length < 2) return false
			estado.modo = dados[0]
			if (dados.length === 2) {
				estado.pvw = entradaDoCodigo(dados[1])
				estado.pvw2 = null
			} else if (dados.length >= 4) {
				estado.pvw = entradaDoCodigo(dados[2])
				estado.pvw2 = entradaDoCodigo(dados[3])
				if (dados[0] === 1 && dados.length >= 6) estado.posicaoPip = dados[5]
			}
			return true
		case CMD.PGM:
			// o modo é de cada barramento: depois de um CUT o PGM pode estar em PIP e o PVW em Principal.
			// O tamanho da resposta diz o modo do PGM (como no Live Plus): 2 Principal, 6 PIP, 10+ Key
			if (dados.length === 2) {
				estado.modoPgm = 0
				estado.pgm = entradaDoCodigo(dados[1])
				estado.pgm2 = null
			} else if (dados.length >= 4) {
				estado.modoPgm = dados.length >= 10 ? 2 : 1
				estado.pgm = entradaDoCodigo(dados[2])
				estado.pgm2 = entradaDoCodigo(dados[3])
			} else return false
			return true
		case CMD.EFEITO:
			if (dados.length < 1) return false
			estado.efeito = dados[0]
			return true
		case CMD.TEMPO:
			if (dados.length < 2 || dados[0] !== 0x00) return false
			estado.tempo = dados[1] / 2 + 0.5
			return true
		case CMD.TBAR:
			if (sub !== 0x02 || dados.length < 1) return false
			estado.tbar = dados[0]
			return true
		case CMD.TIPO_CORTE:
			if (dados.length < 1) return false
			estado.tipoCorte = dados[0]
			return true
		case CMD.AUDIO:
			// [canal, campo, valor] na resposta de 3 dados; [canal, ?, fonte, ?, volume] na leitura completa
			if (dados.length >= 5) {
				const canal = dados[0] === 0 ? 'audio1' : 'audio2'
				estado[canal + 'Fonte'] = dados[2]
				estado[canal + 'Volume'] = dados[4]
				return true
			}
			if (dados.length === 3) {
				const canal = dados[0] === 0 ? 'audio1' : 'audio2'
				if (dados[1] === 0) estado[canal + 'Fonte'] = dados[2]
				else estado[canal + 'Volume'] = dados[2]
				return true
			}
			return false
		case CMD.VERSAO:
			estado.versao = dados.toString('latin1').replace(/\0.*$/s, '').trim()
			return true
		default:
			return false
	}
}

// --- leituras (o app oficial repete isso a cada segundo) ---
const LER = {
	modo: () => montar(CMD.MODO),
	pgm: () => montar(CMD.PGM),
	efeito: () => montar(CMD.EFEITO),
	tempo: () => montar(CMD.TEMPO, [0x00]),
	tbar: () => montar(CMD.TBAR, [], 0x02),
	tipoCorte: () => montar(CMD.TIPO_CORTE),
	audio1: () => montar(CMD.AUDIO, [0x00]),
	audio2: () => montar(CMD.AUDIO, [0x01]),
	versao: () => montar(CMD.VERSAO),
}

// --- comandos ---
const ENVIAR = {
	cut: () => montar(CMD.CUT),
	auto: () => montar(CMD.TEMPO, [0x01]),
	modo: (modo) => montar(CMD.MODO, [modo]),
	/** fonte do PVW no modo Principal */
	pvwPrincipal: (entrada) => montar(CMD.MODO, [0x00, entrada - 1]),
	/** fontes do PVW no PIP (principal + janela) */
	pip: (principal, janela) => montar(CMD.MODO, [0x01, 0x00, principal - 1, janela - 1]),
	/** posição da janela do PIP: 0..4, na ordem dos 5 ícones do Live Plus */
	posicaoPip: (posicao) => montar(CMD.MODO, [0x01, 0x01, posicao]),
	/** fontes do PVW no Key (fundo + recorte) */
	key: (fundo, recorte) => montar(CMD.MODO, [0x02, 0x00, fundo - 1, recorte - 1]),
	efeito: (indice) => montar(CMD.EFEITO, [indice]),
	/**
	 * segundos (0,5 a 5, passo 0,5) -> byte = 2s - 1.
	 * Acima de 5 s o Live Plus escreve o número decimal como se fosse hexa (9 -> 0x09, 11 -> 0x11),
	 * então não dá para saber como a L4 entende 0x0A em diante; fica no trecho em que os dois concordam.
	 */
	tempo: (segundos) => montar(CMD.TEMPO, [0x00, Math.max(0, Math.min(9, Math.round(segundos * 2 - 1)))]),
	tbar: (posicao) => montar(CMD.TBAR, [Math.max(0, Math.min(100, Math.round(posicao)))]),
	tipoCorte: (tipo) => montar(CMD.TIPO_CORTE, [tipo]),
	audioFonte: (canal, fonte) => montar(CMD.AUDIO, [canal, 0x00, fonte]),
	audioVolume: (canal, volume) => montar(CMD.AUDIO, [canal, 0x01, Math.max(0, Math.min(255, Math.round(volume)))]),
}

module.exports = {
	PORTA_PADRAO,
	CMD,
	ENTRADAS,
	MODOS,
	FONTES_AUDIO,
	NUM_EFEITOS,
	checksum,
	montar,
	separar,
	aplicar,
	entradaDoCodigo,
	LER,
	ENVIAR,
}
