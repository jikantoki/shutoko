/**
 * 公共施設の詳細分類（クライアント側の入口、R4 Muse52）。
 * 判定本体は packages/shared/src/publicFacility.ts（データ変換側と共有）。
 * Muse51（屋外広告）は allowCommercialAdsForKind / classifyPublicFacility の
 * allowCommercialAds を参照すること。公共施設名看板・掲示板は維持し、
 * 企業広告・屋上広告塔・壁面広告・店舗看板だけを止める。
 */
export {
  classifyPublicFacility, kindFromName, kindFromTags, kindFromFacilityCategory,
  kindWithinSite, kindFromUsage, isSchoolKind, allowCommercialAdsForKind,
} from '@shutoko/shared'
