/**
 * A marca da Vetor aplicada ao Zelo.
 *
 * O símbolo é o mesmo do brand book: um chevron apontando para nordeste — a
 * direção — com um ponto de origem em laranja, que é a intensidade. Vem dos
 * contornos de `vetor/brand/logo/vetor-logo.svg`, não de uma reconstrução de
 * olho, para que as proporções sejam as mesmas do resto da identidade.
 *
 * A seta usa `currentColor` porque a barra lateral é escura nos dois temas mas
 * a marca aparece também em fundo claro; o ponto continua laranja sempre, já
 * que é ele que carrega a cor da marca.
 */
export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      role="img"
      aria-label="Zelo, da Vetor"
      style={{ flexShrink: 0, display: "block" }}
    >
      <g transform="rotate(-45 16 16)">
        <polygon
          points="9,5 25,16 9,27 9,21.4 17,16 9,10.6"
          fill="currentColor"
        />
      </g>
      <circle cx="6.5" cy="25.5" r="3" fill="#E04A1F" />
    </svg>
  );
}
