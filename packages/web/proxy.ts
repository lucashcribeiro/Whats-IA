import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Checagem otimista antes de qualquer rota.
 *
 * No Next 16 isto se chama Proxy — era o Middleware. E a documentação é
 * explícita: proxy não é solução de autorização, é filtro. Ele roda em toda
 * requisição, inclusive nos prefetch, então só lê o cookie e nunca o banco.
 *
 * O papel dele aqui é um só: quem não tem cookie nenhum vai para o login sem
 * carregar página nenhuma. Quem tem um cookie qualquer passa daqui e é barrado
 * de verdade em `lib/auth.ts`, que confere a assinatura contra o segredo.
 * Aceitar um cookie forjado aqui é inofensivo justamente porque este não é o
 * lugar onde se decide.
 */
const PUBLICAS = ["/login"];

/** Onde o proxy deixa o caminho para o layout ler. */
export const CAMINHO_HEADER = "x-zelo-path";

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;

  // O layout raiz precisa saber em que rota está para não exigir login na
  // própria tela de login — e o Next não expõe o caminho para um layout.
  const comCaminho = new Headers(request.headers);
  comCaminho.set(CAMINHO_HEADER, pathname);
  const segue = () =>
    NextResponse.next({ request: { headers: comCaminho } });

  if (PUBLICAS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return segue();
  }

  const cookie = request.cookies.get("zelo_session")?.value;
  if (!cookie) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    // Para voltar ao que ele tentou abrir depois de entrar.
    if (pathname !== "/") url.searchParams.set("de", pathname);
    return NextResponse.redirect(url);
  }

  return segue();
}

export const config = {
  /*
   * Fora os arquivos internos do Next e os estáticos: mandar um redirect no
   * lugar de um chunk de JavaScript quebra a página em vez de protegê-la.
   */
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|webp)$).*)"],
};
