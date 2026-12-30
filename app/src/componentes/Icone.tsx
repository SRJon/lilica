import { View } from 'react-native';
import type { Icon } from 'phosphor-react-native';
// Um caminho por ícone: o Metro não descarta o que sobra do pacote raiz.
import { SunIcon } from 'phosphor-react-native/src/icons/Sun';
import { NotebookIcon } from 'phosphor-react-native/src/icons/Notebook';
import { UsersThreeIcon } from 'phosphor-react-native/src/icons/UsersThree';
import { PencilLineIcon } from 'phosphor-react-native/src/icons/PencilLine';
import { PackageIcon } from 'phosphor-react-native/src/icons/Package';
import { ShoppingBagIcon } from 'phosphor-react-native/src/icons/ShoppingBag';
import { PrescriptionIcon } from 'phosphor-react-native/src/icons/Prescription';
import { SyringeIcon } from 'phosphor-react-native/src/icons/Syringe';
import { EyedropperIcon } from 'phosphor-react-native/src/icons/Eyedropper';
import { IdentificationBadgeIcon } from 'phosphor-react-native/src/icons/IdentificationBadge';
import { ClockCounterClockwiseIcon } from 'phosphor-react-native/src/icons/ClockCounterClockwise';
import { CalendarBlankIcon } from 'phosphor-react-native/src/icons/CalendarBlank';
import { ClockIcon } from 'phosphor-react-native/src/icons/Clock';
import { PillIcon } from 'phosphor-react-native/src/icons/Pill';
import { ForkKnifeIcon } from 'phosphor-react-native/src/icons/ForkKnife';
import { DropIcon } from 'phosphor-react-native/src/icons/Drop';
import { HeartbeatIcon } from 'phosphor-react-native/src/icons/Heartbeat';
import { ShowerIcon } from 'phosphor-react-native/src/icons/Shower';
import { ToiletIcon } from 'phosphor-react-native/src/icons/Toilet';
import { MoonIcon } from 'phosphor-react-native/src/icons/Moon';
import { SmileyIcon } from 'phosphor-react-native/src/icons/Smiley';
import { WarningIcon } from 'phosphor-react-native/src/icons/Warning';
import { ClockCountdownIcon } from 'phosphor-react-native/src/icons/ClockCountdown';
import { ArrowsSplitIcon } from 'phosphor-react-native/src/icons/ArrowsSplit';
import { CloudSlashIcon } from 'phosphor-react-native/src/icons/CloudSlash';
import { ProhibitIcon } from 'phosphor-react-native/src/icons/Prohibit';
import { XIcon } from 'phosphor-react-native/src/icons/X';
import { CaretLeftIcon } from 'phosphor-react-native/src/icons/CaretLeft';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { CaretDownIcon } from 'phosphor-react-native/src/icons/CaretDown';
import { PlusIcon } from 'phosphor-react-native/src/icons/Plus';
import { MinusIcon } from 'phosphor-react-native/src/icons/Minus';
import { CheckIcon } from 'phosphor-react-native/src/icons/Check';
import { EyeIcon } from 'phosphor-react-native/src/icons/Eye';
import { EyeSlashIcon } from 'phosphor-react-native/src/icons/EyeSlash';
import { CopyIcon } from 'phosphor-react-native/src/icons/Copy';
import { UserPlusIcon } from 'phosphor-react-native/src/icons/UserPlus';
import { DotsThreeCircleIcon } from 'phosphor-react-native/src/icons/DotsThreeCircle';
import { BellIcon } from 'phosphor-react-native/src/icons/Bell';
import { UserIcon } from 'phosphor-react-native/src/icons/User';
import { CircleHalfIcon } from 'phosphor-react-native/src/icons/CircleHalf';
import { SignOutIcon } from 'phosphor-react-native/src/icons/SignOut';
import { usarTema } from '../tema/tema';
import type { NomeCor } from '../tema/tokens';

// Mapa fechado: o nome é o conceito. Nome fora daqui é erro de tipo.
// Fonte: docs/design/direcao.md, seção Ícones.
const ICONES = {
  hoje: SunIcon,
  linhaDoTempo: NotebookIcon,
  equipe: UsersThreeIcon,
  registrar: PencilLineIcon,
  darEntrada: PackageIcon,
  reposicao: ShoppingBagIcon,
  receita: PrescriptionIcon,
  injetavel: SyringeIcon,
  gotas: EyedropperIcon,
  plantao: IdentificationBadgeIcon,
  historicoAlteracoes: ClockCounterClockwiseIcon,
  data: CalendarBlankIcon,
  hora: ClockIcon,
  dose: PillIcon,
  refeicao: ForkKnifeIcon,
  liquido: DropIcon,
  sinalVital: HeartbeatIcon,
  higiene: ShowerIcon,
  evacuacao: ToiletIcon,
  sono: MoonIcon,
  diario: SmileyIcon,
  ocorrencia: WarningIcon,
  doseAtrasada: ClockCountdownIcon,
  conflito: ArrowsSplitIcon,
  naoEnviado: CloudSlashIcon,
  anulado: ProhibitIcon,
  outros: DotsThreeCircleIcon,
  avisos: BellIcon,
  pessoa: UserIcon,
  aparencia: CircleHalfIcon,
  sair: SignOutIcon,
  // Controles. Sem rótulo visível: quem usa dá o nome acessível.
  fechar: XIcon,
  anterior: CaretLeftIcon,
  proximo: CaretRightIcon,
  abrir: CaretDownIcon,
  mais: PlusIcon,
  menos: MinusIcon,
  marcado: CheckIcon,
  mostrarSenha: EyeIcon,
  ocultarSenha: EyeSlashIcon,
  copiar: CopyIcon,
  convidar: UserPlusIcon,
} satisfies Record<string, Icon>;

export type NomeIcone = keyof typeof ICONES;

export interface IconeProps {
  nome: NomeIcone;
  cor?: NomeCor;
  tamanho?: number;
  // Peso `fill`, usado no item ativo da navegação.
  preenchido?: boolean;
}

// Decorativo: o leitor de tela não ouve o ícone. O nome acessível vem do texto ou do rótulo.
export function Icone({ nome, cor = 'texto', tamanho = 24, preenchido = false }: IconeProps) {
  const { cores } = usarTema();
  const Componente = ICONES[nome];
  return (
    <View
      testID={`icone-${nome}`}
      aria-hidden={true}
      importantForAccessibility="no-hide-descendants"
    >
      <Componente
        size={tamanho}
        color={cores[cor]}
        weight={preenchido ? 'fill' : 'regular'}
      />
    </View>
  );
}
