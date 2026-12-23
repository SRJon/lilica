package agenda

import "time"

// Dia é a data civil do instante no fuso do paciente. Sai à meia-noite em UTC,
// como o banco devolve uma coluna `date`.
func Dia(instante time.Time, fuso *time.Location) time.Time {
	return dataCivil(instante.In(fuso))
}

// Limites devolve o início do dia e o do dia seguinte, no fuso do paciente. `dia`
// é uma data civil. Com horário de verão, o dia pode ter 23 ou 25 horas.
func Limites(dia time.Time, fuso *time.Location) (inicio, fim time.Time) {
	ano, mes, d := dia.Date()
	return time.Date(ano, mes, d, 0, 0, 0, 0, fuso), time.Date(ano, mes, d+1, 0, 0, 0, 0, fuso)
}

// dataCivil descarta hora e fuso, para comparar só ano, mês e dia.
func dataCivil(t time.Time) time.Time {
	ano, mes, dia := t.Date()
	return time.Date(ano, mes, dia, 0, 0, 0, 0, time.UTC)
}
