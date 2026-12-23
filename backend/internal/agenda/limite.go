package agenda

import "time"

// ForaDoLimite diz se a dose `nova` fere o intervalo mínimo ou o máximo por dia.
// `dadas` traz as outras doses válidas do remédio, de qualquer prescrição e em
// qualquer ordem, sem a própria `nova`. Precisa cobrir o dia da nova no fuso do
// paciente e o intervalo mínimo antes e depois dela. Limite zero significa sem limite.
func ForaDoLimite(p Prescricao, dadas []time.Time, nova time.Time, fuso *time.Location) bool {
	dia := Dia(nova, fuso)
	noDia := 0
	for _, dada := range dadas {
		// Abs: a dose que chega atrasada pode ser anterior à já gravada.
		if nova.Sub(dada).Abs() < p.IntervaloMinimo {
			return true
		}
		if Dia(dada, fuso).Equal(dia) {
			noDia++
		}
	}
	return p.MaximoDia > 0 && noDia >= p.MaximoDia
}
