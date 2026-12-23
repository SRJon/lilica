package dose

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/estoque"
	"github.com/SRJon/lilica/backend/internal/plantao"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

// Respostas aceitas por Resolver.
const (
	// MesmaDose diz que os dois relatos são de uma dose só: o segundo é anulado.
	MesmaDose = "mesma_dose"
	// DoseAMais diz que a pessoa tomou duas vezes: o segundo relato também baixa.
	DoseAMais = "dose_a_mais"
)

// motivoMesmaDose é o motivo da anulação que a linha do tempo mostra.
const motivoMesmaDose = "Mesma dose"

// Resolver encerra o conflito do segundo relato (RF-20). Só `dose_a_mais` baixa o
// estoque, porque o segundo relato entrou sem baixa.
func Resolver(ctx context.Context, pool *pgxpool.Pool, m acesso.Membro, registro uuid.UUID, resposta string, agora time.Time) error {
	if resposta != MesmaDose && resposta != DoseAMais {
		return campoInvalido("resposta")
	}
	return banco.EmTransacao(ctx, pool, func(tx pgx.Tx) error {
		r, remedio, err := travarRelato(ctx, tx, m.Paciente, registro)
		if err != nil {
			return err
		}
		if err := podeResolver(ctx, tx, m, agora); err != nil {
			return err
		}
		switch {
		case r.ConflitoCom == nil:
			return naoEncontrado()
		case r.ConflitoResolucao != nil || r.AnuladoEm != nil:
			return web.Falha(http.StatusConflict, "conflito_resolvido", "")
		case resposta == MesmaDose:
			return anularRelato(ctx, tx, m, r, agora)
		case *r.Resultado != Dada:
			return campoInvalido("resposta")
		}
		return aceitarDoseAMais(ctx, tx, m, r, remedio, agora)
	})
}

// travarRelato segura o remédio antes de ler o conflito, na ordem do registro e da
// anulação da dose. A primeira leitura só acha o remédio, que nunca muda.
func travarRelato(ctx context.Context, tx pgx.Tx, paciente, id uuid.UUID) (r repository.Registro, remedio repository.Remedio, err error) {
	if r, err = lerRelato(ctx, tx, paciente, id); err != nil {
		return r, remedio, err
	}
	if remedio, err = estoque.Travar(ctx, tx, paciente, *r.RemedioID); err != nil {
		return r, remedio, err
	}
	r, err = lerRelato(ctx, tx, paciente, id)
	return r, remedio, err
}

func lerRelato(ctx context.Context, tx pgx.Tx, paciente, id uuid.UUID) (repository.Registro, error) {
	r, err := repository.New(tx).RegistroPorId(ctx, id)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return repository.Registro{}, fmt.Errorf("ler o relato em conflito: %w", err)
	}
	if err != nil || r.PacienteID != paciente || r.Tipo != "dose" {
		return repository.Registro{}, naoEncontrado()
	}
	return r, nil
}

// podeResolver aceita o responsável, e a cuidadora só de plantão. Chame depois da
// trava: o plantão pode ter trocado durante a espera.
func podeResolver(ctx context.Context, tx pgx.Tx, m acesso.Membro, agora time.Time) error {
	if m.Papel == "responsavel" {
		return nil
	}
	atual, err := plantao.Atual(ctx, tx, m.Paciente, agora)
	if err != nil {
		return err
	}
	if atual == nil || atual.Cuidadora.ID != m.Usuario {
		return web.Falha(http.StatusForbidden, "papel_insuficiente", "")
	}
	return nil
}

// anularRelato tira o segundo relato, que nunca baixou. O conflito de outros com ele
// segue a regra de `registro.Anular`: outra dose dada em aberto impede a anulação, e a
// recusa volta a valer.
func anularRelato(ctx context.Context, tx pgx.Tx, m acesso.Membro, r repository.Registro, agora time.Time) error {
	q := repository.New(tx)
	aberto, err := q.RegistroDadaEmConflito(ctx, repository.RegistroDadaEmConflitoParams{
		PacienteID: m.Paciente, RemedioID: *r.RemedioID, ID: r.ID,
	})
	if err != nil {
		return fmt.Errorf("procurar outro conflito com o relato: %w", err)
	}
	if aberto {
		return web.Falha(http.StatusConflict, "conflito_aberto", "")
	}
	n, err := q.RegistroAnular(ctx, repository.RegistroAnularParams{
		Agora: agora, AutorID: m.Usuario, Motivo: motivoMesmaDose, ID: r.ID, PacienteID: m.Paciente,
	})
	if err != nil {
		return fmt.Errorf("anular o segundo relato: %w", err)
	}
	if n != 1 {
		return fmt.Errorf("anular o segundo relato: %d linhas alteradas", n)
	}
	err = q.RegistroEncerrarConflitos(ctx, repository.RegistroEncerrarConflitosParams{
		ID: r.ID, AutorID: m.Usuario, Agora: agora, PacienteID: m.Paciente, RemedioID: *r.RemedioID,
	})
	if err != nil {
		return fmt.Errorf("encerrar o conflito do segundo relato: %w", err)
	}
	return nil
}

// aceitarDoseAMais baixa a quantidade do segundo relato, com a hora dele, e avisa.
func aceitarDoseAMais(ctx context.Context, tx pgx.Tx, m acesso.Membro, r repository.Registro, remedio repository.Remedio, agora time.Time) error {
	n, err := repository.New(tx).DoseResolverComoAMais(ctx, repository.DoseResolverComoAMaisParams{
		AutorID: m.Usuario, Agora: agora, ID: r.ID, PacienteID: m.Paciente,
	})
	if err != nil {
		return fmt.Errorf("resolver como dose a mais: %w", err)
	}
	if n != 1 {
		return fmt.Errorf("resolver como dose a mais: %d linhas alteradas", n)
	}
	relato := Entrada{ID: r.ID, OcorridoEm: r.OcorridoEm}
	if err := baixar(ctx, tx, m, relato, remedio.ID, *r.Quantidade, agora); err != nil {
		return err
	}
	return registrarOcorrencia(ctx, tx, m, r, remedio.Nome)
}

// registrarOcorrencia põe a dose a mais na linha do tempo, na hora em que ela ocorreu e
// com quem resolveu como autor. O nome do remédio fica no texto, e nunca no push.
func registrarOcorrencia(ctx context.Context, tx pgx.Tx, m acesso.Membro, r repository.Registro, remedio string) error {
	id, err := repository.New(tx).RegistroInserir(ctx, repository.RegistroInserirParams{
		ID: uuid.New(), PacienteID: m.Paciente, Tipo: "ocorrencia", AutorID: m.Usuario, OcorridoEm: r.OcorridoEm, Dia: r.Dia,
		Texto: "Dose a mais: " + remedio + ".", Dados: json.RawMessage(`{"ocorrencia":"outra"}`), Importante: true,
	})
	if err != nil {
		return fmt.Errorf("gravar a ocorrência da dose a mais: %w", err)
	}
	// Como em toda ocorrência importante, quem gravou não recebe o próprio aviso.
	return aviso.Enfileirar(ctx, tx, aviso.Aviso{
		Paciente: m.Paciente, Tipo: push.TipoOcorrenciaImportante, Assunto: id.String(),
		Para: aviso.Responsaveis, Exceto: m.Usuario,
	})
}

func naoEncontrado() error { return web.Falha(http.StatusNotFound, "nao_encontrado", "") }
