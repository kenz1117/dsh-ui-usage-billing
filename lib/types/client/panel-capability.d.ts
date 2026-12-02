/** 左侧主面板双槽位（main + sidebar.panellist）的运行时能力（issue #144）。 */
export interface BillingPanelCapability {
    /** 两个宿主槽位是否同时可用。 */
    available: () => boolean;
    /** 订阅能力变化；组件挂载时另读 available() 取初值。 */
    subscribe: (listener: () => void) => () => void;
    setMain: (present: boolean) => void;
    setNavigation: (present: boolean) => void;
}
/** 只有双槽位同时存在才允许隐藏底部入口，避免单侧能力造成不可恢复的空白。 */
export declare function createBillingPanelCapability(): BillingPanelCapability;
//# sourceMappingURL=panel-capability.d.ts.map