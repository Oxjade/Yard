package space.yardstore.app.features.auth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Your interests' rules and words (InterestsView.kt). Mirrors the iOS HomeInterestsTests › Your interests. */
class InterestsEditingTest {

    @Test fun editorSavesOnlyWhenThePicksChange() {
        assertFalse(InterestsEditing.hasChanges(emptyList(), emptyList(), "", ""))
        assertFalse(InterestsEditing.hasChanges(listOf("bags", "tops"), listOf("vintage"), "tops,bags", "vintage"))
        assertTrue(InterestsEditing.hasChanges(listOf("tops"), emptyList(), "", ""))
        assertTrue(InterestsEditing.hasChanges(listOf("tops"), emptyList(), "tops", "vintage"))
        assertTrue(InterestsEditing.hasChanges(emptyList(), emptyList(), "tops", ""))
    }

    @Test fun savedToastAndSettingsRowValue() {
        assertEquals("Saved. For you now leads with what you picked.", InterestsEditing.savedMessage(3))
        assertEquals("Saved. For you shows a bit of everything for now.", InterestsEditing.savedMessage(0))
        assertEquals("Not set", InterestsEditing.rowValue("", ""))
        assertEquals("1 pick", InterestsEditing.rowValue("", "vintage"))
        assertEquals("3 picks", InterestsEditing.rowValue("tops,bags,tops", "vintage"))
    }

    @Test fun pageWords() {
        assertEquals("Your interests", InterestsEditing.TITLE)
        assertEquals("What do you shop for?", InterestsEditing.CATEGORIES_TITLE)
        assertEquals("Which vibes feel like you?", InterestsEditing.LOOKS_TITLE)
        assertTrue(InterestsEditing.INTRO.endsWith("Kept on this phone."))
    }

    @Test fun settingTheSamePicksDoesNotCountAsAChange() {
        // No preferences in plain unit tests: the stored picks always read "".
        val before = AuthOnboarding.picksVersion
        AuthOnboarding.interests = ""
        AuthOnboarding.aesthetics = ""
        assertEquals(before, AuthOnboarding.picksVersion)
        AuthOnboarding.interests = "tops"
        assertEquals(before + 1, AuthOnboarding.picksVersion)
    }
}
