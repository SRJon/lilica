// Package montagem liga as rotas, o banco, o agendador e o servidor HTTP.
package montagem

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"slices"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SRJon/lilica/backend/internal/acesso"
	"github.com/SRJon/lilica/backend/internal/agendador"
	"github.com/SRJon/lilica/backend/internal/armario"
	"github.com/SRJon/lilica/backend/internal/aviso"
	"github.com/SRJon/lilica/backend/internal/banco"
	"github.com/SRJon/lilica/backend/internal/catalogo"
	"github.com/SRJon/lilica/backend/internal/config"
	"github.com/SRJon/lilica/backend/internal/conta"
	"github.com/SRJon/lilica/backend/internal/convite"
	"github.com/SRJon/lilica/backend/internal/dados"
	"github.com/SRJon/lilica/backend/internal/dose"
	"github.com/SRJon/lilica/backend/internal/equipe"
	"github.com/SRJon/lilica/backend/internal/historico"
	"github.com/SRJon/lilica/backend/internal/paciente"
	"github.com/SRJon/lilica/backend/internal/plantao"
	"github.com/SRJon/lilica/backend/internal/prescricao"
	"github.com/SRJon/lilica/backend/internal/push"
	"github.com/SRJon/lilica/backend/internal/registro"
	"github.com/SRJon/lilica/backend/internal/remedio"
	"github.com/SRJon/lilica/backend/internal/reposicao"
	"github.com/SRJon/lilica/backend/internal/repository"
	"github.com/SRJon/lilica/backend/internal/web"
)

const (
	prazoDoCabecalho = 10 * time.Second
	prazoDeLeitura   = 30 * time.Second
	// prazoDeEscrita conta desde o cabeçalho e inclui o trabalho da rota. Passa dos
	// 30 s em que o Nginx desiste, para o corte vir dele, com 504.
	prazoDeEscrita = 35 * time.Second
	prazoParado    = 2 * time.Minute
	// prazoDoHistorico vale para exportar e apagar, que crescem com o tempo de uso.
	prazoDoHistorico = 10 * time.Minute

	// prazoDaSaude fica abaixo dos 3 s do HEALTHCHECK da imagem.
	prazoDaSaude   = 2 * time.Second
	prazoDaConexao = 15 * time.Second
	prazoDoPool    = time.Second
)

// prazosDaParada contam desde o sinal. Com o do pool, somam menos que os 10 s que o
// Docker espera por padrão antes de matar o processo. O compose de produção dá 20 s.
var prazosDaParada = parada{pedidos: 6 * time.Second, agendador: 8 * time.Second}

type parada struct{ pedidos, agendador time.Duration }

// Dependencias é o que as rotas dividem.
type Dependencias struct {
	Pool *pgxpool.Pool
	// Contas guarda o limite de login na memória, então a API inteira usa a mesma.
	Contas     *conta.Servico
	URLPublica string
	Logger     *slog.Logger
}

// Rotas lista todas as rotas da API. Aceita Dependencias vazia para só listar.
func Rotas(d Dependencias) []web.Rota {
	return slices.Concat(
		[]web.Rota{{Metodo: http.MethodGet, Padrao: "/api/saude", Publica: true, Handler: saude(d.Pool)}},
		d.Contas.Rotas(),
		convite.Rotas(d.Pool, d.Contas, d.URLPublica),
		catalogo.Rotas(d.Pool),
		aviso.Rotas(d.Pool),
		paciente.Rotas(d.Pool),
		equipe.Rotas(d.Pool),
		remedio.Rotas(d.Pool),
		historico.Rotas(d.Pool),
		prescricao.Rotas(d.Pool),
		dose.Rotas(d.Pool),
		registro.Rotas(d.Pool),
		armario.Rotas(d.Pool),
		reposicao.Rotas(d.Pool),
		plantao.Rotas(d.Pool),
		semPressa(dados.Rotas(d.Pool, d.Contas)),
	)
}

// Servidor monta a API. Só a rota marcada como pública fica sem a sessão.
func Servidor(d Dependencias) http.Handler {
	mux := http.NewServeMux()
	for _, rota := range Rotas(d) {
		handler := acesso.Proteger(d.Pool, rota)
		if !rota.Publica {
			handler = d.Contas.Autenticar(handler)
		}
		mux.Handle(rota.Metodo+" "+rota.Padrao, handler)
	}
	return web.Registrar(d.Logger, comErroDaAPI(mux))
}

// comErroDaAPI troca o 404 e o 405 em texto puro do ServeMux pela forma de erro da API.
func comErroDaAPI(mux *http.ServeMux) http.Handler {
	semRota := web.Adaptar(func(http.ResponseWriter, *http.Request) error {
		return web.Falha(http.StatusNotFound, "nao_encontrado", "")
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doMux, padrao := mux.Handler(r)
		if padrao != "" {
			mux.ServeHTTP(w, r)
			return
		}
		s := sonda{cabecalho: http.Header{}}
		doMux.ServeHTTP(&s, r)
		if s.status != http.StatusMethodNotAllowed {
			semRota.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Allow", s.cabecalho.Get("Allow"))
		// O pacote web não tem mensagem para o 405.
		_ = web.Responder(w, s.status, map[string]string{
			"codigo": "metodo_invalido", "mensagem": "Método inválido.", "detalhe": "",
		})
	})
}

// sonda recebe a resposta do ServeMux e guarda só o status e o cabeçalho.
type sonda struct {
	cabecalho http.Header
	status    int
}

func (s *sonda) Header() http.Header         { return s.cabecalho }
func (s *sonda) WriteHeader(status int)      { s.status = status }
func (s *sonda) Write(b []byte) (int, error) { return len(b), nil }

func saude(pool *pgxpool.Pool) web.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		ctx, cancelar := context.WithTimeout(r.Context(), prazoDaSaude)
		defer cancelar()
		if _, err := repository.New(pool).SaudeBanco(ctx); err != nil {
			return fmt.Errorf("consultar o banco: %w", err)
		}
		return web.Responder(w, http.StatusOK, map[string]string{"situacao": "ok"})
	}
}

// semPressa estende o prazo de escrita da conexão só para as rotas dadas.
func semPressa(rotas []web.Rota) []web.Rota {
	for i, rota := range rotas {
		rotas[i].Handler = func(w http.ResponseWriter, r *http.Request) error {
			err := http.NewResponseController(w).SetWriteDeadline(time.Now().Add(prazoDoHistorico))
			// Sem conexão de verdade não há prazo para estender.
			if err != nil && !errors.Is(err, http.ErrNotSupported) {
				return fmt.Errorf("estender o prazo da conexão: %w", err)
			}
			return rota.Handler(w, r)
		}
	}
	return rotas
}

// Servir prepara o banco, abre a porta e atende até o contexto acabar. O erro cita o
// nome da variável que falhou, nunca o valor.
func Servir(ctx context.Context, cfg config.Config, logger *slog.Logger) error {
	if err := conferirURLPublica(cfg); err != nil {
		return err
	}
	emissor, err := emissorDe(ctx, cfg.ArquivoFCM, logger)
	if err != nil {
		return err
	}
	pool, err := Conectar(ctx, cfg.URLBanco)
	if err != nil {
		return err
	}
	defer fechar(pool)
	if err := banco.Migrar(ctx, cfg.URLBanco); err != nil {
		return fmt.Errorf("as migrações falharam: %s", motivo(err))
	}
	if err := catalogo.Semear(ctx, pool); err != nil {
		return fmt.Errorf("a carga do catálogo falhou: %s", motivo(err))
	}

	ouvinte, err := new(net.ListenConfig).Listen(ctx, "tcp", ":"+cfg.Porta)
	if err != nil {
		return fmt.Errorf("PORTA: não deu para abrir: %s", motivo(err))
	}
	servidor := novoServidor(Servidor(Dependencias{
		Pool: pool, Contas: conta.Novo(pool, cfg), URLPublica: cfg.URLPublica, Logger: logger,
	}), logger)
	logger.Info("api_no_ar", "porta", ouvinte.Addr().(*net.TCPAddr).Port)
	err = atender(ctx, servidor, ouvinte, agendador.Novo(pool, emissor, time.Now).Iniciar, prazosDaParada)
	logger.Info("api_parada")
	return err
}

func novoServidor(handler http.Handler, logger *slog.Logger) *http.Server {
	return &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: prazoDoCabecalho,
		ReadTimeout:       prazoDeLeitura,
		WriteTimeout:      prazoDeEscrita,
		IdleTimeout:       prazoParado,
		MaxHeaderBytes:    16 << 10,
		ErrorLog:          slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}
}

// atender serve até o contexto acabar. Depois para de aceitar, espera os pedidos em
// curso e espera emSegundoPlano, para quem chama poder fechar o pool.
func atender(ctx context.Context, servidor *http.Server, ouvinte net.Listener, emSegundoPlano func(context.Context), prazos parada) error {
	ctxDoPlano, pararPlano := context.WithCancel(ctx)
	defer pararPlano()
	planoParou := make(chan struct{})
	go func() {
		defer close(planoParou)
		emSegundoPlano(ctxDoPlano)
	}()
	caiu := make(chan error, 1)
	go func() { caiu <- servidor.Serve(ouvinte) }()

	var falha error
	select {
	case <-ctx.Done():
	case err := <-caiu:
		falha = fmt.Errorf("o servidor HTTP caiu: %s", motivo(err))
	}
	pararPlano()
	fimDoPlano := time.After(prazos.agendador)

	limite, cancelar := context.WithTimeout(context.WithoutCancel(ctx), prazos.pedidos)
	defer cancelar()
	if servidor.Shutdown(limite) != nil {
		_ = servidor.Close() // cancela o contexto dos pedidos que sobraram
		falha = errors.Join(falha, errors.New("a parada cortou pedidos em curso"))
	}
	select {
	case <-planoParou:
	case <-fimDoPlano:
		falha = errors.Join(falha, errors.New("o agendador não parou no prazo"))
	}
	return falha
}

// fechar limita a espera do pool, que não fecha com uma conexão ainda em uso.
func fechar(pool *pgxpool.Pool) {
	fechou := make(chan struct{})
	go func() {
		defer close(fechou)
		pool.Close()
	}()
	select {
	case <-fechou:
	case <-time.After(prazoDoPool):
	}
}

// Conectar abre o pool com prazo. O erro não leva a URL do banco.
func Conectar(ctx context.Context, urlDoBanco string) (*pgxpool.Pool, error) {
	ctx, cancelar := context.WithTimeout(ctx, prazoDaConexao)
	defer cancelar()
	pool, err := banco.Conectar(ctx, urlDoBanco)
	if err != nil {
		return nil, fmt.Errorf("DATABASE_URL: o banco não respondeu: %s", motivo(err))
	}
	return pool, nil
}

// conferirURLPublica recusa a configuração que geraria link de convite quebrado.
func conferirURLPublica(cfg config.Config) error {
	if cfg.URLPublica == "" {
		if cfg.CookieSeguro {
			return errors.New("LILICA_URL_PUBLICA vazia: LILICA_COOKIE_SEGURO verdadeiro exige a origem do app")
		}
		return nil
	}
	endereco, err := url.Parse(cfg.URLPublica)
	if err != nil || endereco.Host == "" || endereco.Scheme != "https" && endereco.Scheme != "http" {
		return errors.New("LILICA_URL_PUBLICA não é um endereço http ou https")
	}
	return nil
}

func emissorDe(ctx context.Context, arquivo string, logger *slog.Logger) (push.Emissor, error) {
	if arquivo == "" {
		logger.Warn("push_desligado", "motivo", "FCM_CREDENCIAL_ARQUIVO vazia")
		return push.Mudo{}, nil
	}
	credencial, err := os.ReadFile(arquivo)
	if err != nil {
		return nil, fmt.Errorf("FCM_CREDENCIAL_ARQUIVO: não deu para ler o arquivo: %s", motivo(err))
	}
	emissor, err := push.NovoFCM(ctx, credencial, nil)
	if err != nil {
		return nil, fmt.Errorf("FCM_CREDENCIAL_ARQUIVO: %w", push.ErrCredencialFCM)
	}
	return emissor, nil
}

// SemDado devolve o erro que pode ir para a saída. Passa o erro de texto fixo, que não
// embrulha outro. O do banco pode citar o valor recusado, então só sai o tipo.
func SemDado(err error) error {
	if _, doBanco := errors.AsType[*pgconn.PgError](err); !doBanco && errors.Unwrap(err) == nil {
		return err
	}
	return fmt.Errorf("falha inesperada: %s", motivo(err))
}

// motivo descreve a falha sem o texto dela, que pode levar a URL do banco, um caminho
// ou um dado da pessoa.
func motivo(err error) string {
	if doBanco, ok := errors.AsType[*pgconn.PgError](err); ok {
		return "sqlstate " + doBanco.Code
	}
	if doSistema, ok := errors.AsType[syscall.Errno](err); ok {
		return doSistema.Error()
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "prazo esgotado"
	}
	for causa := errors.Unwrap(err); causa != nil; causa = errors.Unwrap(err) {
		err = causa
	}
	return fmt.Sprintf("%T", err)
}
