/** next/link for the offline app: a plain link to the hash route. */
export default function Link({ href, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a href={href.startsWith("/") ? `#${href}` : href} {...rest} />;
}
