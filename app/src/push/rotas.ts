// Sem import: o service worker da web leva este arquivo dentro dele.
// Uma entrada por tipo de backend/internal/push/texto.go. O teste confere a lista.
export const ROTAS_DO_AVISO: ReadonlyMap<string, string> = new Map([
  ['lembrete_dose', '/'],
  ['dose_atrasada', '/'],
  ['dose_sem_registro', '/'],
  ['dose_conflito', '/'],
  ['dose_fora_do_limite', '/linha-do-tempo'],
  ['conferir_antes', '/'],
  ['reposicao_aberta', '/reposicoes'],
  ['reposicao_parada', '/reposicoes'],
  ['ocorrencia_importante', '/linha-do-tempo'],
  ['prescricao_alterada', '/remedios'],
  ['frasco_vencendo', '/remedios'],
  ['resumo_do_dia', '/linha-do-tempo'],
  // Hoje mostra por 24 horas o que parou, com link para a ficha.
  ['remedio_parado', '/'],
  ['remedio_voltou', '/remedios'],
  ['conferir_parada', '/'],
]);

export function rotaDoAviso(tipo: string): string {
  return ROTAS_DO_AVISO.get(tipo) ?? '/';
}
