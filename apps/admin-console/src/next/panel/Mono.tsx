/** Machine data (a code, an id, a unit) in its own left-to-right run. */
export function Mono({ value }: Readonly<{ value: string }>): React.JSX.Element {
  return (
    <bdi dir="ltr" className="d-mono">
      {value}
    </bdi>
  );
}
