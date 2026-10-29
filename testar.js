/**
 * Teste do protocolo direto na L4 (sem Companion): node testar.js [IP] [--pvw]
 * Lê o estado; com --pvw troca o PVW para outra entrada e devolve (não mexe no PGM).
 */
const net = require('net')
const P = require('./src/protocolo')

const ip = process.argv.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || '192.168.3.117'
const trocarPvw = process.argv.includes('--pvw')
const estado = {}
let buffer = Buffer.alloc(0)
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

const s = net.connect(P.PORTA_PADRAO, ip)
s.on('data', (d) => {
	buffer = Buffer.concat([buffer, d])
	const r = P.separar(buffer)
	buffer = r.resto
	for (const m of r.mensagens) P.aplicar(estado, m)
})
s.on('error', (e) => {
	console.error('erro:', e.message)
	process.exit(1)
})

async function lerTudo() {
	// a L4 só responde à 1ª mensagem de cada pacote: uma por vez
	for (const f of Object.values(P.LER)) {
		s.write(f())
		await espera(20)
	}
	await espera(300)
	return { ...estado }
}

s.on('connect', async () => {
	const antes = await lerTudo()
	console.log('estado:', antes)
	if (trocarPvw && antes.modo === 0 && antes.pvw) {
		const outra = antes.pvw === 1 ? 2 : 1
		s.write(P.ENVIAR.pvwPrincipal(outra))
		await espera(300)
		const depois = await lerTudo()
		console.log(`PVW ${antes.pvw} -> pedido ${outra} -> lido ${depois.pvw}`, depois.pvw === outra ? 'OK' : 'FALHOU')
		s.write(P.ENVIAR.pvwPrincipal(antes.pvw))
		await espera(300)
		const volta = await lerTudo()
		console.log(`devolvido: PVW ${volta.pvw}`, volta.pvw === antes.pvw ? 'OK' : 'FALHOU')
	}
	s.destroy()
})
