/** 宿主 main 主面板：复用完整仪表盘，不再套底部触发器或 Modal（issue #144）。 */
import type { ReactNode } from 'react';
import { type UsageBillingProps } from './UsageBilling.tsx';
type UsageBillingMainPanelProps = Omit<UsageBillingProps, 'wide' | 'embeddedSettings' | 'embeddedPanel' | 'renderSlot' | '__renders'>;
export declare function UsageBillingMainPanel(props: UsageBillingMainPanelProps): ReactNode;
export {};
//# sourceMappingURL=UsageBillingMainPanel.d.ts.map