import { Aviso } from '../componentes/Aviso';

// Aviso no fim do formulário, com quantos campos ainda têm mensagem de erro.
export function AvisoDeCampos({ quantos }: { quantos: number }) {
  return quantos === 1 ? (
    <Aviso tipo="atraso" titulo="Falta corrigir um campo">
      Veja a mensagem em vermelho acima.
    </Aviso>
  ) : (
    <Aviso tipo="atraso" titulo={`Falta corrigir ${quantos} campos`}>
      Veja as mensagens em vermelho acima.
    </Aviso>
  );
}
