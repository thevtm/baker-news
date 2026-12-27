/** Reads the page number from an address such as `/?page=2`. The first page has no number. */
export function validatePageSearch(search: Record<string, unknown>): { page?: number } {
  const page = Number(search.page);
  // Leaving out an invalid page isn't enough: the router then keeps the value from the address
  return { page: Number.isInteger(page) && page > 1 && page <= 1_000_000 ? page : undefined };
}
