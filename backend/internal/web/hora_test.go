package web_test

import (
	"testing"
	"time"

	"github.com/SRJon/lilica/backend/internal/web"
)

func TestHoraDeFato(t *testing.T) {
	agora := time.Date(2026, 12, 22, 15, 0, 0, 0, time.UTC)
	for nome, caso := range map[string]struct {
		quando time.Time
		aceita bool
	}{
		"agora":             {agora, true},
		"ontem":             {agora.AddDate(0, 0, -1), true},
		"no piso":           {time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC), true},
		"antes do piso":     {time.Date(2019, 12, 31, 23, 59, 59, 0, time.UTC), false},
		"relógio zerado":    {time.Unix(0, 0), false},
		"ano zero":          {time.Date(0, 1, 1, 0, 0, 0, 0, time.FixedZone("", 5*3600)), false},
		"sem hora":          {time.Time{}, false},
		"cinco minutos":     {agora.Add(5 * time.Minute), true},
		"mais que o limite": {agora.Add(5*time.Minute + time.Second), false},
	} {
		if obtida := web.HoraDeFato(caso.quando, agora); obtida != caso.aceita {
			t.Errorf("%s: aceita = %v, esperado %v", nome, obtida, caso.aceita)
		}
	}
}
