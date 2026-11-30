// Editor de compose: o CodeEditor genérico com YAML. Carregado sob demanda (chunk separado).
import CodeEditor from '../../components/CodeEditor'

interface Props {
  value: string
  onChange?: (value: string) => void
  readOnly: boolean
  /** Rótulo acessível do editor. */
  label?: string
  /** Classes de altura do contêiner. */
  className?: string
}

export default function ComposeEditor({ label = 'Compose', ...rest }: Props) {
  return <CodeEditor {...rest} label={label} language="yaml" />
}
