import re

files = ['order.html', 'portal.html']

replacements = {
    'lp-wrap': 'wrap variant-marketing',
    'lp-nav': 'nav-bar variant-marketing',
    'lp-nav-item': 'nav-link',
    'lp-hero': 'hero variant-marketing',
    'lp-eyebrow': 'eyebrow variant-marketing',
    'lp-lede': 'lede variant-marketing',
    'lp-cta-row': 'cta-row variant-marketing',
    'lp-proof': 'proof variant-marketing',
    'lp-section': 'section variant-marketing',
    'lp-catalog': 'grid variant-marketing',
    'lp-skel': 'skeleton',
    'lp-steps': 'steps variant-marketing',
    'lp-step': 'step variant-marketing',
    'lp-status': 'status variant-marketing',
    'lp-field': 'form-input',
    'lp-table': 'table variant-marketing',
    'lp-foot': 'foot variant-marketing',
    'lp-status-foot': 'text-muted',
    'lp-nav-compact': 'nav-compact',
    'lp-nav-menu': 'nav-menu',
    'lp-nav-burger': 'nav-burger',
    'lp-nav-panel': 'nav-panel',
    'lp-card': 'card variant-marketing',
    'lp-skel': 'skeleton',
}

for f in files:
    with open(f, 'r') as file:
        content = file.read()
    
    for old, new in replacements.items():
        # Replace class attributes
        content = re.sub(f'class="({old})"', f'class="{new}"', content)
        content = re.sub(f'class="({old}) ', f'class="{new} ', content)
        content = content.replace(f' class="{old}"', f' class="{new}"')
        content = content.replace(f' class="{old} "', f' class="{new} "')
        # Replace in CSS selectors
        content = content.replace(f'.{old}', f'.{new}')
        content = content.replace(f'#{old}', f'#{new}')
    
    with open(f, 'w') as file:
        file.write(content)
    print(f"Updated {f}")

