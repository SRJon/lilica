import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { usarPaciente } from '../../../api/cliente';
import { usarRemedio } from '../../../api/consultas';
import { MODOS } from '../../../telas/estoque';
import { SemFicha } from '../../../telas/FichaDoRemedio';
import { Estoque } from '../../../telas/FormEstoque';

type Parametro = string | string[] | undefined;
const primeiro = (valor: Parametro) => (Array.isArray(valor) ? valor[0] : valor);

export default function EstoqueDoRemedio() {
  const parametros = useLocalSearchParams<{ remedio: string | string[]; modo?: string | string[] }>();
  const id = primeiro(parametros.remedio) ?? '';
  const pedido = primeiro(parametros.modo);
  const modo = MODOS.find((nome) => nome === pedido);
  const consulta = usarRemedio(usarPaciente().id, id);
  const [guardadoEm] = useState(consulta.dataUpdatedAt);
  // Como no cadastro: só abre com leitura boa desta visita. O tamanho guardado da embalagem pode ser velho.
  if (!consulta.data || consulta.dataUpdatedAt === guardadoEm) return <SemFicha consulta={{ ...consulta, data: undefined }} />;
  return <Estoque key={`${id} ${modo ?? ''}`} ficha={consulta.data} modo={modo} />;
}
