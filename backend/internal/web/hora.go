package web

import "time"

// ToleranciaRelogio aceita o relógio adiantado do aparelho.
const ToleranciaRelogio = 5 * time.Minute

// primeiraHora é o piso dos fatos. O aparelho sem relógio certo volta a 1970, e o ano
// zero nem sai em JSON: gravado, ele derrubaria toda leitura que o inclui.
var primeiraHora = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

// HoraDeFato diz se a hora enviada pode ser a de um fato já ocorrido.
func HoraDeFato(quando, agora time.Time) bool {
	return !quando.Before(primeiraHora) && !quando.After(agora.Add(ToleranciaRelogio))
}
