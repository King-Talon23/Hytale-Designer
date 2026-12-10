package skineditor;

import com.hypixel.hytale.codec.Codec;
import com.hypixel.hytale.codec.KeyedCodec;
import com.hypixel.hytale.codec.builder.BuilderCodec;
import com.hypixel.hytale.component.Ref;
import com.hypixel.hytale.component.Store;
import com.hypixel.hytale.protocol.packets.interface_.CustomPageLifetime;
import com.hypixel.hytale.protocol.packets.interface_.CustomUIEventBindingType;
import com.hypixel.hytale.server.core.entity.entities.player.pages.InteractiveCustomUIPage;
import com.hypixel.hytale.server.core.ui.Anchor;
import com.hypixel.hytale.server.core.ui.Value;
import com.hypixel.hytale.server.core.ui.builder.EventData;
import com.hypixel.hytale.server.core.ui.builder.UICommandBuilder;
import com.hypixel.hytale.server.core.ui.builder.UIEventBuilder;
import com.hypixel.hytale.server.core.universe.PlayerRef;
import com.hypixel.hytale.server.core.universe.world.storage.EntityStore;

import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import javax.annotation.Nonnull;

/**
 * The in-game wardrobe: the open Lumberjack wardrobe with two racks. The top one holds the player's own skin (the in-game preset
 * slots join it once Hytale allows sign-in); the bottom one the skins saved in the website's Locker ("My skins" in the skins folder),
 * all on one rail that slides along under the mouse wheel when the pointer is on it (a controller moves between the racks and along
 * them with the game's own focus moves), each on a hook with the picture the site saves beside it. Pointing at a skin with the mouse
 * lifts it off the rail on its hanger and pops it out bigger (the worn one is not marked: user 11-28); choosing it (left click, Enter,
 * or A) wears it at once and closes the wardrobe (the mod writes Wearing.json, so custom pieces and the keepOwn rule work as from the
 * site); the own skin gives the real one back. It opens with the doors shut and folds them open on their hinges. Opened by
 * using the Designer Wardrobe block, or any of the game's wardrobes in WardrobeSets (each in its own look); no commands.
 */
final class WardrobePage extends InteractiveCustomUIPage<WardrobePage.Event> {
    static final String PAGE_ID = "HytaleDesigner_Wardrobe";
    static final String LAYOUT = "Pages/HytaleDesigner/Wardrobe.ui";
    static final String CARD = "Pages/HytaleDesigner/WardrobeCard.ui";

    private final Wardrobe wardrobe;
    private final PlayerRef who;
    private final java.util.function.BiConsumer<Ref<EntityStore>, java.util.UUID> dressNow;   // the plugin dresses the player at once
    private final String layout;                                // the wardrobe set's own art and layout (WardrobeSets)
    private final String spot;                                  // this player at this wardrobe block: reopening it brings back the skin last touched
    private int hovered = -2;                                   // the hanger under the pointer: -1 = own skin, 0.. = bottom rack, -2 = none
    static final String NO_PIC = "UI/Custom/Pages/Memories/MissingIcon.png";
    private List<Wardrobe.Look> looks = List.of();
    private int favCount = 0;
    private String status = "";
    private volatile boolean gone;                              // closed or dismissed: no more updates for this page
    private Ref<EntityStore> ref; private Store<EntityStore> store;
    private volatile boolean again;                             // drawn again after a picture reload: the doors are already open
    static final int FOLD_STEPS = 12, FOLD_STEP_MS = 40, FOLD_HOLD_MS = 120;   // the doors shut a moment, then half a second to open
    static final double DOOR_OPEN = 160;                        // degrees the open doors are drawn at (render-wardrobe.py's DOOR)

    WardrobePage(PlayerRef who, Wardrobe wardrobe, String layout, String spot, java.util.function.BiConsumer<Ref<EntityStore>, java.util.UUID> dressNow) {
        super(who, CustomPageLifetime.CanDismissOrCloseThroughInteraction, Event.CODEC);
        this.wardrobe = wardrobe; this.who = who; this.dressNow = dressNow; this.layout = layout; this.spot = spot;
    }

    @Override
    public void build(@Nonnull Ref<EntityStore> ref, @Nonnull UICommandBuilder ui, @Nonnull UIEventBuilder ev, @Nonnull Store<EntityStore> store) {
        this.ref = ref; this.store = store; wardrobe.opened(this);
        ui.append(layout);
        looks = wardrobe.looks();
        favCount = 0;
        for (Wardrobe.Look l : looks) if (l.fav()) favCount++;
        int otherCount = looks.size() - favCount;
        int show = -1; String worn = wardrobe.wornName();      // open with the worn skin in view, or the one last touched at this wardrobe
        for (int i = 0; i < looks.size(); i++) if (looks.get(i).name().equals(worn)) show = i;
        Integer last = spot == null ? null : wardrobe.pageAt(spot);
        if (last != null && last < looks.size()) show = last;
        for (int i = 0; i < looks.size(); i++) {
            boolean fav = i < favCount;
            String grid = fav ? "#FavGrid" : "#Grid";
            int idx = fav ? i : i - favCount;
            ui.append(grid, CARD);
            String card = grid + "[" + idx + "] ";
            bind(ev, card + "#Card", Integer.toString(i));
            ui.set(card + "#Name.Text", looks.get(i).name());
            ui.set(card + "#Fav.Visible", fav);
            String pic = looks.get(i).picture();
            ui.set(card + "#Pic.AssetPath", pic != null ? pic : NO_PIC);
        }
        if (show > 0 && show < favCount) ui.set("#FavGrid.ScrollChildIndexIntoView", show);
        else if (show > favCount) ui.set("#Grid.ScrollChildIndexIntoView", show - favCount);
        String own = wardrobe.ownPicture(who.getUuid(), false);
        if (own != null) ui.set("#OwnPic.AssetPath", own);
        ui.set("#OwnName.Text", who.getUsername());
        bind(ev, "#OwnCard", "own");
        ui.set("#FavEmpty.Visible", favCount == 0);
        ui.set("#Count.Text", Integer.toString(otherCount));
        ui.set("#Empty.Visible", otherCount == 0);
        render(ui);
        var world = store.getExternalData().getWorld();
        int[][] doors = doorPlaces(layout);
        drawn = hasFrames(layout);
        if (doors != null && again) for (String side : new String[] {"L", "R"}) { ui.set("#Shut" + side + ".Visible", false); ui.set("#Open" + side + ".Visible", true); }
        else if (doors != null) for (int k = 1; k <= FOLD_STEPS; k++) {
            int step = k;
            CompletableFuture.delayedExecutor(FOLD_HOLD_MS + (long) k * FOLD_STEP_MS, TimeUnit.MILLISECONDS)
                .execute(() -> world.execute(() -> { if (showing(ref, store)) fold(doors, step); }));
        }
    }

    /** the client has reloaded its pictures: build the screen afresh, or it keeps showing pieces of the wrong ones */
    void redraw() {
        Ref<EntityStore> r = ref; Store<EntityStore> s = store; if (r == null || s == null) return;
        s.getExternalData().getWorld().execute(() -> { if (!showing(r, s)) { wardrobe.closed(this); return; } again = true; rebuild(); });
    }

    /** this page is still the one the player has open (an update meant for it must never reach another page) */
    private boolean showing(Ref<EntityStore> ref, Store<EntityStore> store) {
        try {
            if (gone || !ref.isValid()) return false;
            var p = store.getComponent(ref, com.hypixel.hytale.server.core.entity.entities.Player.getComponentType());
            return p != null && p.getPageManager().getCustomPage() == this;
        } catch (Exception e) { return false; }
    }

    /** the layout has the doors' swing drawn step by step (#F1L..#F11R, render-wardrobe.py): fold() shows those instead of squeezing */
    private boolean drawn;
    static boolean hasFrames(String layout) {
        try (var in = WardrobePage.class.getResourceAsStream("/Common/UI/Custom/" + layout)) {
            return in != null && new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8).contains("Group #F" + (FOLD_STEPS - 1) + "R ");
        } catch (Exception e) { return false; }
    }

    static final String[] DOOR_IDS = {"ShutL", "OpenL", "ShutR", "OpenR"};

    /** each door picture's place in the layout (render-wardrobe.py writes them), or null when the layout has none */
    static int[][] doorPlaces(String layout) {
        try (var in = WardrobePage.class.getResourceAsStream("/Common/UI/Custom/" + layout)) {
            if (in == null) return null;
            String ui = new String(in.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            int[][] out = new int[DOOR_IDS.length][];
            for (int i = 0; i < DOOR_IDS.length; i++) {
                var m = java.util.regex.Pattern.compile("Group #" + DOOR_IDS[i] + " \\{\\s*Anchor: \\(Left: (-?\\d+), Top: (-?\\d+), Width: (\\d+), Height: (\\d+)\\)").matcher(ui);
                if (!m.find()) return null;
                out[i] = new int[] {Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)), Integer.parseInt(m.group(4))};
            }
            return out;
        } catch (Exception e) { return null; }
    }

    /** one step of the doors folding open: eased out to DOOR_OPEN; up to 90 degrees the shut front narrows to its hinge (the
     *  wardrobe's outer edge), past it the open inside widens out from there (as wide as drawn at DOOR_OPEN) */
    private void fold(int[][] d, int step) {
        if (gone || again) return;
        if (drawn) {                                                  // a set with the swing drawn in 3D: one picture a step, no squeezing
            UICommandBuilder ui = new UICommandBuilder();
            for (String side : new String[] {"L", "R"}) {
                if (step == 1) ui.set("#Shut" + side + ".Visible", false); else ui.set("#F" + (step - 1) + side + ".Visible", false);
                if (step == FOLD_STEPS) ui.set("#Open" + side + ".Visible", true); else ui.set("#F" + step + side + ".Visible", true);
            }
            try { sendUpdate(ui, null, false); } catch (Exception ignored) { }
            return;
        }
        double t = (double) step / FOLD_STEPS, a = Math.toRadians(DOOR_OPEN * (1 - Math.pow(1 - t, 2.2)));
        boolean out = Math.cos(a) <= 0;
        double shut = Math.max(0, Math.cos(a)), open = Math.max(0, -Math.cos(a) / -Math.cos(Math.toRadians(DOOR_OPEN)));
        UICommandBuilder ui = new UICommandBuilder();
        for (int i = 0; i < DOOR_IDS.length; i++) {
            int[] p = d[i]; boolean left = i < 2, isShut = i % 2 == 0;
            boolean show = isShut ? !out : out;
            ui.set("#" + DOOR_IDS[i] + ".Visible", show);
            if (!show) continue;
            int w = Math.max(1, (int) Math.round(p[2] * (isShut ? shut : open)));
            int[] sh = d[left ? 0 : 2];                               // the shut picture: its outer edge is the hinge
            int shutHinge = left ? sh[0] : sh[0] + sh[2];
            if (isShut) ui.setObject("#" + DOOR_IDS[i] + ".Anchor", box(left ? shutHinge : shutHinge - w, p[1], w, p[3]));
            else {                                                    // the open picture's hinge edge is drawn a little off the shut one's: slide across
                int openHinge = left ? p[0] + p[2] : p[0], hinge = (int) Math.round(shutHinge + (openHinge - shutHinge) * open);
                ui.setObject("#" + DOOR_IDS[i] + ".Anchor", box(left ? hinge - w : hinge, p[1], w, p[3]));
            }
        }
        try { sendUpdate(ui, null, false); } catch (Exception ignored) { }
    }

    @Override
    public void onDismiss(@Nonnull Ref<EntityStore> ref, @Nonnull Store<EntityStore> store) { gone = true; wardrobe.closed(this); super.onDismiss(ref, store); }

    private static void bind(UIEventBuilder ev, String sel, String slot) {
        ev.addEventBinding(CustomUIEventBindingType.Activating, sel, EventData.of("Type", "Wear").append("Slot", slot), false);
        ev.addEventBinding(CustomUIEventBindingType.MouseEntered, sel, EventData.of("Type", "Enter").append("Slot", slot), false);
        ev.addEventBinding(CustomUIEventBindingType.MouseExited, sel, EventData.of("Type", "Leave").append("Slot", slot), false);
    }

    @Override
    public void handleDataEvent(@Nonnull Ref<EntityStore> ref, @Nonnull Store<EntityStore> store, @Nonnull Event e) {
        if (e.type == null || e.slot == null) return;
        int i;
        try { i = "own".equals(e.slot) ? -1 : Integer.parseInt(e.slot); } catch (NumberFormatException x) { return; }
        if (i < -1 || i >= looks.size()) return;
        UICommandBuilder ui = new UICommandBuilder();
        switch (e.type) {
            case "Enter" -> hovered = i;
            case "Leave" -> { if (hovered == i) hovered = -2; }
            case "Wear" -> {
                if (i >= 0 && spot != null) wardrobe.leavePage(spot, i);
                try { if (i == -1) wardrobe.wearOwn(); else wardrobe.wear(looks.get(i)); }
                catch (Exception ex) { status = "Could not change: " + ex.getMessage(); break; }
                dressNow.accept(ref, who.getUuid());                           // the skin changes the moment it is chosen, not at the next tick
                gone = true; wardrobe.closed(this); close(); return;                                // chosen: the wardrobe shuts, the player walks off in it
            }
            default -> { return; }
        }
        render(ui); sendUpdate(ui, null, false);
    }

    /** the one under the pointer is lifted (the worn one is not marked: user 11-28) with their coat hangers (hook off the rail) and pop out bigger;
     *  they grow around the hanger's shoulder bar (96 below the rack's top, less the lift), so a skin never leaves its
     *  hanger. Shoulders sit 32% down a site picture and 36% down the game's own avatar picture (0.617 as wide as tall). */
    private void render(UICommandBuilder ui) {
        for (int i = 0; i < looks.size(); i++) {
            String card = i < favCount ? "#FavGrid[" + i + "] " : "#Grid[" + (i - favCount) + "] ";
            boolean lift = hovered == i; int s = lift ? 102 : 86, up = lift ? LIFT : 0;
            ui.setObject(card + "#Hanger.Anchor", box(16, 23 - up, 63, 86));
            ui.setObject(card + "#Pic.Anchor", box(47 - s / 2, 96 - up - Math.round(s * 0.32f), s, s));
        }
        boolean lift = hovered == -1; int h = lift ? 108 : 92, w = Math.round(h * 0.617f), up = lift ? LIFT : 0;
        ui.setObject("#OwnHanger.Anchor", box(16, 23 - up, 63, 86));
        ui.setObject("#OwnPic.Anchor", box(47 - w / 2, 96 - up - Math.round(h * 0.36f), w, h));
        ui.set("#Status.Text", status);
    }

    static final int LIFT = 12;                                 // how far the pointed-at skin's hanger is lifted off the rail

    private static Anchor box(int left, int top, int width, int height) {
        Anchor a = new Anchor(); a.setLeft(Value.of(left)); a.setTop(Value.of(top)); a.setWidth(Value.of(width)); a.setHeight(Value.of(height));
        return a;
    }

    static final class Event {
        static final BuilderCodec<Event> CODEC = BuilderCodec.builder(Event.class, Event::new)
            .append(new KeyedCodec<>("Type", Codec.STRING), (o, v) -> o.type = v, o -> o.type).add()
            .append(new KeyedCodec<>("Slot", Codec.STRING), (o, v) -> o.slot = v, o -> o.slot).add()
            .build();
        String type;
        String slot;
    }
}
