import type { SvgIconProps } from '@mui/material'
import type { ComponentType } from 'react'
import SmartphoneIcon from '@mui/icons-material/Smartphone'
import LaptopIcon from '@mui/icons-material/Laptop'
import TwoWheelerIcon from '@mui/icons-material/TwoWheeler'
import PedalBikeIcon from '@mui/icons-material/PedalBike'
import DirectionsCarIcon from '@mui/icons-material/DirectionsCar'
import HandymanIcon from '@mui/icons-material/Handyman'
import WatchIcon from '@mui/icons-material/Watch'
import DiamondIcon from '@mui/icons-material/Diamond'
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera'
import TvIcon from '@mui/icons-material/Tv'
import HeadphonesIcon from '@mui/icons-material/Headphones'
import CreditCardIcon from '@mui/icons-material/CreditCard'
import CheckroomIcon from '@mui/icons-material/Checkroom'
import Inventory2Icon from '@mui/icons-material/Inventory2'

// Category is free text, so match loosely. Order matters: "motorbike" must hit motor before bike,
// and "headphones" / "earphones" must hit headphone before phone.
const RULES: [RegExp, ComponentType<SvgIconProps>][] = [
  [/headphone|earphone|earbud|audio|speaker/i, HeadphonesIcon],
  [/phone|mobile|tablet|ipad/i, SmartphoneIcon],
  [/laptop|computer|\bpc\b|macbook|notebook/i, LaptopIcon],
  [/motor|scooter|boda/i, TwoWheelerIcon],
  [/bike|bicycle|cycle/i, PedalBikeIcon],
  [/\bcar\b|vehicle|truck/i, DirectionsCarIcon],
  [/tool|drill|saw|hammer|generator/i, HandymanIcon],
  [/watch/i, WatchIcon],
  [/luxury|jewel|ring|bag|diamond|gold/i, DiamondIcon],
  [/camera|lens|drone/i, PhotoCameraIcon],
  [/\btv\b|television|monitor|screen/i, TvIcon],
  [/card/i, CreditCardIcon],
  [/shoe|sneaker|cloth|shirt|fashion|dress/i, CheckroomIcon],
]

export function CategoryIcon({ category, ...props }: { category: string } & SvgIconProps) {
  const Icon = RULES.find(([re]) => re.test(category))?.[1] ?? Inventory2Icon
  return <Icon {...props} />
}
