import React from 'react';

export type MobilePanelTab = 'footprint' | 'tpo' | 'dom';

interface MobileTabsProps {
  active: MobilePanelTab;
  onChange: (tab: MobilePanelTab) => void;
}

export const MobileTabs: React.FC<MobileTabsProps> = ({ active, onChange }) => {
  const tabs: { id: MobilePanelTab; label: string }[] = [
    { id: 'footprint', label: 'Footprint' },
    { id: 'tpo', label: 'TPO' },
    { id: 'dom', label: 'DOM' },
  ];

  return (
    <nav
      aria-label="Paneles de análisis"
      className="flex min-[980px]:hidden items-center border-b border-[#1D2535] bg-[#0F141D] shrink-0"
    >
      {tabs.map((tab) => {
        const isActive = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`flex-1 h-11 text-xs font-semibold transition-colors border-b-2 whitespace-nowrap ${
              isActive
                ? 'border-blue-500 text-[#E6EDF3] bg-[#131924]'
                : 'border-transparent text-[#8B97AB] hover:text-[#E6EDF3]'
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
};
