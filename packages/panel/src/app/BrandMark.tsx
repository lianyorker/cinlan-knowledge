/** 星澜品牌标，与官网和 Studio 共用同一张 cinlan-mark.png。 */
export function BrandMark({ size = 32 }: { size?: number }) {
  return <img src="/panel/cinlan-mark.png" width={size} height={size} alt="" />;
}
