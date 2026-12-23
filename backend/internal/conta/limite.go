package conta

import (
	"net/http"
	"net/netip"
	"slices"
	"sync"
	"time"
)

const (
	maximoFalhas  = 10
	janelaFalhas  = 15 * time.Minute
	tetoDeChaves  = 10_000
	prefixoIPv6   = 64
	prefixoDeIP   = "ip:"
	prefixoDeFone = "tel:"
)

// limite conta as falhas de login por chave, em memória. Reiniciar a API zera a conta.
type limite struct {
	mu     sync.Mutex
	teto   int
	falhas map[string][]time.Time
}

func novoLimite(teto int) *limite {
	return &limite{teto: teto, falhas: make(map[string][]time.Time)}
}

// reservar conta uma falha em cada chave antes de a senha ser conferida, ou
// devolve falso sem contar nada se alguma chave já está bloqueada. Contar só
// depois deixaria um lote de pedidos simultâneos passar do limite.
func (l *limite) reservar(agora time.Time, chaves ...string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, chave := range chaves {
		if len(l.recentes(chave, agora)) >= maximoFalhas {
			return false
		}
	}
	for _, chave := range chaves {
		if _, existe := l.falhas[chave]; !existe && len(l.falhas) >= l.teto {
			l.abrirEspaco(agora, chaves)
		}
		l.falhas[chave] = append(l.falhas[chave], agora)
	}
	return true
}

// devolver desfaz a reserva de um login que não falhou.
func (l *limite) devolver(reservada time.Time, chaves ...string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, chave := range chaves {
		for i, falha := range l.falhas[chave] {
			if falha.Equal(reservada) {
				l.falhas[chave] = append(l.falhas[chave][:i], l.falhas[chave][i+1:]...)
				break
			}
		}
		if len(l.falhas[chave]) == 0 {
			delete(l.falhas, chave)
		}
	}
}

// recentes descarta as falhas fora da janela e devolve as que sobram.
func (l *limite) recentes(chave string, agora time.Time) []time.Time {
	falhas := l.falhas[chave]
	for len(falhas) > 0 && agora.Sub(falhas[0]) >= janelaFalhas {
		falhas = falhas[1:]
	}
	if len(falhas) == 0 {
		delete(l.falhas, chave)
		return nil
	}
	l.falhas[chave] = falhas
	return falhas
}

// abrirEspaco tira as chaves vencidas. Se nenhuma venceu, tira a de menos
// falhas: assim ninguém enche a memória para soltar uma chave bloqueada. As
// chaves do próprio pedido ficam, senão uma tiraria a outra e a falha sumiria.
func (l *limite) abrirEspaco(agora time.Time, doPedido []string) {
	menor, menosFalhas := "", maximoFalhas+1
	for chave := range l.falhas {
		if n := len(l.recentes(chave, agora)); n > 0 && n < menosFalhas && !slices.Contains(doPedido, chave) {
			menor, menosFalhas = chave, n
		}
	}
	if len(l.falhas) >= l.teto {
		delete(l.falhas, menor)
	}
}

// chaveIP usa o X-Real-IP, que o Nginx sempre sobrescreve. O IPv6 conta por /64,
// porque um só cliente costuma ter o bloco inteiro.
func chaveIP(r *http.Request) string {
	ip, err := netip.ParseAddr(r.Header.Get("X-Real-IP"))
	if err != nil {
		conexao, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil {
			return prefixoDeIP + "desconhecido"
		}
		ip = conexao.Addr()
	}
	ip = ip.Unmap().WithZone("")
	if ip.Is6() {
		if bloco, err := ip.Prefix(prefixoIPv6); err == nil {
			ip = bloco.Addr()
		}
	}
	return prefixoDeIP + ip.String()
}
